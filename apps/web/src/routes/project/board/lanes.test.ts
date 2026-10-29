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
  run(session('rogue', { issueN: 580, startedAt: at(0.5) })); // working with no claim
  run(session('lost', { issueN: 999, startedAt: at(0.25) })); // an issue the snapshot doesn't know
  run(session('finished', { status: 'idle', issueN: 545 })); // its issue landed today
  run(session('lingers', { status: 'idle', issueN: 400 })); // its issue landed yesterday
  run(session('wrapping', { issueN: 436 })); // still working on a closed issue

  put(
    issue('a/capitol', 467, { title: 'station packing', claimedBy: 'MSI-0-0', claimedAt: at(1) }),
  );
  put(issue('a/capitol', 580));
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

  it('works: sessions in flight here, working before waiting', () => {
    expect(b.working.map((c) => c.session.sessionId)).toEqual([
      'busy',
      'wrapping',
      'rogue',
      'lost',
      'asks',
    ]);
    expect(b.working[0]!.issue?.title).toBe('station packing');
    expect(b.working[4]!.issue).toBeNull();
  });

  it('idles apart from the working, except on an issue that has closed', () => {
    expect(b.idle.map((c) => c.session.sessionId)).toEqual(['idle']);
  });

  it('flags a session on an open issue nobody claimed, and nothing it cannot see', () => {
    const flagged = [...b.working, ...b.idle].filter((c) => c.unclaimed);
    expect(flagged.map((c) => c.session.sessionId)).toEqual(['rogue']);
  });

  it('claims only what no live session here is on, newest first', () => {
    expect(b.claimed.map((c) => [c.issue.n, c.stale])).toEqual([
      [563, false], // its session is done, so nothing here holds it
      [302, true], // a session in another project doesn't count, and 45h is past the 24h a claim lasts
    ]);
  });

  it('lands: closed since local midnight, newest first', () => {
    expect(b.landed.map((c) => c.issue.n)).toEqual([436, 545, 400]);
    expect(b.landed.map((c) => c.earlier)).toEqual([false, false, true]);
  });

  it('puts an idle session on a closed issue on its Landed card, and keeps a busy one working', () => {
    const on = (n: number) => b.landed.find((c) => c.issue.n === n)!.lingering;
    expect(on(545).map((s) => s.sessionId)).toEqual(['finished']);
    expect(on(400).map((s) => s.sessionId)).toEqual(['lingers']); // yesterday's, while it lingers
    expect(on(436)).toEqual([]);
  });

  it('decides with the Needs you selector, narrowed to this project', () => {
    expect(b.decide.map((d) => d.issue.n)).toEqual([557, 570]);
    const field = needsYou(fixture(), NOW).filter((d) => d.issue.projectId === 'a/capitol');
    expect(b.decide).toEqual(field);
  });

  it('is empty for a project with nothing going on', () => {
    expect(board(fixture(), 'nobody/here', NOW)).toEqual({
      working: [],
      idle: [],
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
