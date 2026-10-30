import { describe, expect, it } from 'vitest';
import {
  emptySnapshot,
  type Issue,
  type Project,
  type PullRequest,
  type Session,
} from '@signal/shared';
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
    expect(b.landed.map((c) => c.issue?.n)).toEqual([436, 545, 400]);
    expect(b.landed.map((c) => c.earlier)).toEqual([false, false, true]);
  });

  it('puts an idle session on a closed issue on its Landed card, and keeps a busy one working', () => {
    const on = (n: number) => b.landed.find((c) => c.issue?.n === n)!.lingering;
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
      review: [],
      landed: [],
      decide: [],
      blocked: [],
      stalls: [],
    });
  });
});

const pr = (n: number, extra: Partial<PullRequest> = {}): PullRequest => ({
  projectId: 'a/capitol',
  n,
  title: `pr ${n}`,
  url: `https://github.com/a/capitol/pull/${n}`,
  state: 'open',
  isDraft: false,
  headRef: `issue-${n - 100}`,
  headSha: 'abc',
  baseRef: 'main',
  mergeable: 'mergeable',
  mergeState: 'clean',
  checks: 'success',
  additions: 10,
  deletions: 2,
  changedFiles: 3,
  comments: 0,
  closes: [],
  issueN: null,
  presentation: null,
  createdAt: at(-10),
  updatedAt: at(1),
  mergedAt: null,
  ...extra,
});

describe('board: Review and merged PRs (#78)', () => {
  function withPulls() {
    const s = fixture();
    const put = (p: PullRequest) => (s.pulls[`${p.projectId}#${p.n}`] = p);
    put(pr(601, { createdAt: at(-5), issueN: 467 })); // ready, younger
    put(pr(602, { createdAt: at(-20), checks: null })); // ready: no checks at all (TheCapitol)
    put(pr(603, { checks: 'failure' })); // needs a fix
    put(pr(604, { mergeable: 'conflicting', mergeState: 'dirty' })); // needs a fix
    put(pr(605, { checks: 'pending' })); // running
    put(pr(606, { mergeable: 'unknown' })); // running until GitHub decides
    put(pr(607, { isDraft: true, mergeState: 'draft' }));
    put(pr(608, { projectId: 'a/soba' })); // another project
    // Merged today: one closes #436 (closed today), one is named for an issue still open.
    put(pr(610, { state: 'merged', issueN: 436, mergedAt: at(13.5) }));
    put(pr(611, { state: 'merged', issueN: 467, mergedAt: at(11) }));
    put(pr(612, { state: 'merged', mergedAt: at(-2) })); // merged yesterday
    return s;
  }
  const b = board(withPulls(), 'a/capitol', NOW);

  it('reviews: open PRs here, ready first, then fix, running, draft; oldest first in each', () => {
    expect(b.review.map((c) => [c.pr.n, c.status])).toEqual([
      [602, 'ready'],
      [601, 'ready'],
      [603, 'fix'],
      [604, 'fix'],
      [605, 'running'],
      [606, 'running'],
      [607, 'draft'],
    ]);
  });

  it("carries a PR's issue and the live session working it", () => {
    const card = b.review.find((c) => c.pr.n === 601)!;
    expect(card.issue?.title).toBe('station packing');
    expect(card.session?.sessionId).toBe('busy');
    expect(b.review.find((c) => c.pr.n === 602)!.session).toBeNull();
  });

  it('lands merged PRs today: on their issue when it closed today, else on their own', () => {
    expect(b.landed.map((c) => [c.issue?.n ?? null, c.pr?.n ?? null, c.closedAt])).toEqual([
      [436, 610, at(13.5)],
      [467, 611, at(11)],
      [545, null, at(9)],
      [400, null, at(-0.5)], // yesterday's, here while a session on it lingers
    ]);
  });
});

describe('board: a claim still held after it landed (#80)', () => {
  it('flags a merged PR whose issue is still claimed, and nothing else', () => {
    const s = fixture();
    s.pulls['a/capitol#611'] = pr(611, { state: 'merged', issueN: 467, mergedAt: at(11) });
    s.issues['a/capitol#545'] = { ...s.issues['a/capitol#545']!, claimedBy: 'MSI-7-7' };
    const held = board(s, 'a/capitol', NOW).landed.map((c) => [c.issue?.n ?? c.pr?.n, c.held]);
    expect(held).toEqual([
      [436, null],
      [467, { n: 467, by: 'MSI-0-0' }],
      [545, { n: 545, by: 'MSI-7-7' }],
      [400, null],
    ]);
  });
});

describe('board: epics ready to close out (#134)', () => {
  it('marks a card on an epic whose sub-issues are all closed, and nothing else', () => {
    const s = fixture();
    const epic = (n: number, completed: number, extra: Partial<Issue> = {}) =>
      (s.issues[`a/capitol#${n}`] = issue('a/capitol', n, {
        labels: ['epic'],
        subIssues: { total: 7, completed },
        ...extra,
      }));
    epic(101, 7, { claimedBy: 'MSI-7-7', claimedAt: at(10) }); // held, no session: Claimed
    epic(131, 3, { claimedBy: 'MSI-8-8', claimedAt: at(11) }); // still tracking
    epic(140, 7, { claimedBy: 'MSI-9-9', claimedAt: at(12) });
    s.sessions.closer = session('closer', { issueN: 140 }); // closing it out: Working
    const b = board(s, 'a/capitol', NOW);
    expect(b.claimed.filter((c) => c.closeout).map((c) => c.issue.n)).toEqual([101]);
    expect(b.claimed.find((c) => c.issue.n === 131)!.closeout).toBe(false);
    expect(b.working.filter((c) => c.closeout).map((c) => c.session.sessionId)).toEqual(['closer']);
    expect([...b.working, ...b.idle].filter((c) => c.session.sessionId !== 'closer')).toSatisfy(
      (cards: { closeout: boolean }[]) => cards.every((c) => !c.closeout),
    );
  });
});

describe('startOfDay', () => {
  it('is local midnight', () => {
    expect(startOfDay(NOW)).toBe(MIDNIGHT);
    expect(startOfDay(MIDNIGHT)).toBe(MIDNIGHT);
    expect(startOfDay(MIDNIGHT - 1)).toBe(MIDNIGHT - 86_400_000);
  });
});
