import { describe, expect, it } from 'vitest';
import {
  emptySnapshot,
  slotsOf,
  type EpicHold,
  type Issue,
  type Project,
  type PullRequest,
  type Run,
  type Session,
  type Snapshot,
} from '@signal/shared';
import { board } from '../project/board/lanes';
import { fieldCounts } from './counts';
import {
  blockedRuns,
  epicProgress,
  heldText,
  liveEpicRun,
  liveEpicText,
  offBase,
  offBaseHint,
  offBaseText,
  progressText,
  stalls,
  waitingText,
} from './epicRuns';
import { fieldProjects } from './model';
import { blockedRows } from './working';

// The issue's own chain (#167): epic #600 with A (#601) first, then B (#602) and C (#603) both
// after A, and the close-out after all three.
const NOW = Date.parse('2026-10-29T15:00:00Z');
const at = (min: number) => new Date(NOW + min * 60_000).toISOString();
const P = 'a/capitol';
const A = 601;
const B = 602;
const C = 603;
const EPIC = 600;

const project = (id: string, hidden = false): Project => ({
  id,
  name: id.split('/').pop()!,
  path: `/dev/${id}`,
  remote: `https://github.com/${id}.git`,
  aliases: [],
  hidden,
  links: [],
});
const issue = (n: number, extra: Partial<Issue> = {}): Issue => ({
  projectId: P,
  n,
  title: n === EPIC ? 'Run an epic' : `sub-issue ${n}`,
  state: 'open',
  labels: n === EPIC ? ['epic'] : [],
  updatedAt: at(-600),
  claimedBy: null,
  claimedAt: null,
  ...extra,
});
const run = (id: string, n: number, status: Run['status'], result: unknown): Run => ({
  id,
  kind: 'agent',
  args: [],
  status,
  startedAt: at(-30),
  endedAt: null,
  sessionId: null,
  result,
  target: 'worktree',
  url: null,
  projectId: P,
  issueN: n,
  skillId: null,
});
const hold = (blockedBy: number[], extra: Partial<EpicHold> = {}): EpicHold => ({
  epic: EPIC,
  blockedBy,
  name: `#${blockedBy.join(',')} waits`,
  cwd: null,
  worktree: null,
  ...extra,
});
const session = (id: string, n: number): Session => ({
  sessionId: id,
  pid: 1,
  projectId: P,
  cwd: `/dev/${P}`,
  kind: 'bg',
  name: `#${n} sub-issue ${n}`,
  status: 'working',
  issueN: n,
  rssBytes: 0,
  startedAt: at(-29),
  seenAt: at(0),
});

/** A running with its session; B, C and the close-out blocked on it. */
function chain(): Snapshot {
  const s = emptySnapshot();
  s.projects = { [P]: project(P) };
  for (const n of [EPIC, A, B, C]) s.issues[`${P}#${n}`] = issue(n);
  s.issues[`${P}#${EPIC}`]!.subIssueLinks = [A, B, C].map((n) => ({
    n,
    title: `sub-issue ${n}`,
    state: 'open',
    blockedBy: null,
    dependsOn: n === A ? [] : [A],
  })) as Issue['subIssueLinks'];
  s.runs = {
    a: { ...run('a', A, 'running', { epic: EPIC }), sessionId: 'sa' },
    b: run('b', B, 'blocked', hold([A])),
    c: run('c', C, 'blocked', hold([A])),
    z: run('z', EPIC, 'blocked', hold([A, B, C], { closeOut: true })),
  };
  s.sessions = { sa: session('sa', A) };
  return s;
}

/** A's run failed: signald paused everything behind it (#165's `pauseBehind`). */
function failed(): Snapshot {
  const s = chain();
  s.sessions = {};
  s.runs.a = { ...s.runs.a!, status: 'failed', endedAt: at(-5), result: { epic: EPIC } };
  const paused = { by: A, status: 'failed' as const, at: at(-5) };
  for (const id of ['b', 'c', 'z']) {
    const r = s.runs[id]!;
    s.runs[id] = { ...r, result: { ...(r.result as EpicHold), paused } };
  }
  return s;
}

const runsOf = (s: Snapshot) => ({
  sessions: Object.values(s.sessions),
  runs: Object.values(s.runs),
});

describe('blocked epic runs on the Board (#167)', () => {
  it('draws B and C as waiting on #A, and the close-out behind them all', () => {
    const lanes = board(chain(), P, NOW);
    const subs = lanes.blocked.filter((b) => !b.hold.closeOut);
    expect(subs.map((b) => [b.n, waitingText(b)])).toEqual([
      [B, `waiting on #${A}`],
      [C, `waiting on #${A}`],
    ]);
    const closeOut = lanes.blocked.find((b) => b.hold.closeOut)!;
    expect(closeOut.n).toBe(EPIC);
    expect(closeOut.title).toBe('Run an epic');
    // A is a session at work, not a blocked card.
    expect(lanes.working.map((c) => c.session.issueN)).toEqual([A]);
  });

  it("leaves the slot count as it is: blocked runs hold no slot and aren't in the queue", () => {
    const s = chain();
    const without = emptySnapshot();
    without.sessions = s.sessions;
    without.runs = { a: s.runs.a! };
    const slots = slotsOf(runsOf(s), 3, NOW);
    expect(slots).toEqual(slotsOf(runsOf(without), 3, NOW));
    expect(slots.used).toBe(1);
    expect(slots.queue).toEqual([]);
  });

  it('lists them apart in the Working pane, saying the epic', () => {
    const rows = blockedRows(chain(), NOW);
    expect(rows.map((r) => [r.issue.n, r.note, r.closeOut, r.paused])).toEqual([
      [B, `waiting on #${A}`, false, false],
      [C, `waiting on #${A}`, false, false],
      [EPIC, `waiting on #${A}, #${B}, #${C}`, true, false],
    ]);
    expect(rows[0]!.ms).toBe(30 * 60_000);
  });

  it('says which failure holds a paused branch', () => {
    const lanes = board(failed(), P, NOW);
    expect(lanes.blocked.map((b) => waitingText(b))).toEqual([
      `paused · #${A} failed`,
      `paused · #${A} failed`,
      `paused · #${A} failed`,
    ]);
  });

  it('says blockers in another repo too', () => {
    expect(waitingText({ waitingOn: ['#4', 'a/soba#9'], paused: null })).toBe(
      'waiting on #4, a/soba#9',
    );
  });

  it('removes the cards when the epic run is cancelled', () => {
    const s = chain();
    for (const id of ['b', 'c', 'z'])
      s.runs[id] = {
        ...s.runs[id]!,
        status: 'stopped',
        result: { cancelled: { name: 'x' }, epic: EPIC, epicCancelled: true },
      };
    expect(board(s, P, NOW).blocked).toEqual([]);
    expect(blockedRows(s, NOW)).toEqual([]);
    expect(stalls(s, NOW)).toEqual([]);
  });

  it("keeps another project's blocked runs off this Board", () => {
    expect(board(chain(), 'a/soba', NOW).blocked).toEqual([]);
  });
});

describe('a failed sub-issue in Needs you (#167)', () => {
  it('is one item naming B and C as held', () => {
    const list = stalls(failed(), NOW);
    expect(list).toHaveLength(1);
    const [s] = list;
    expect(s!.by).toEqual({ n: A, title: `sub-issue ${A}`, status: 'failed' });
    expect(s!.epic).toEqual({ n: EPIC, title: 'Run an epic' });
    expect(s!.held.map((b) => b.n)).toEqual([B, C, EPIC]);
    expect(heldText(s!.held)).toBe(`holds #${B}, #${C} and the close-out`);
    expect(s!.days).toBeCloseTo(5 / 1440);
  });

  it('is on the Board too, in Decide, and in the Field count', () => {
    const s = failed();
    expect(board(s, P, NOW).stalls.map((x) => x.by.n)).toEqual([A]);
    expect(fieldCounts(s).needs).toBe(1);
    expect(fieldCounts(chain()).needs).toBe(0);
    // The project's own pane and header count it with its decisions.
    expect(fieldProjects(s, NOW).find((p) => p.id === P)!.needs).toBe(1);
    expect(fieldProjects(chain(), NOW).find((p) => p.id === P)!.needs).toBe(0);
  });

  it('goes once A is relaunched, or closed', () => {
    const relaunched = failed();
    relaunched.runs.a2 = { ...run('a2', A, 'running', null), startedAt: at(-1) };
    expect(stalls(relaunched, NOW)).toEqual([]);
    expect(blockedRows(relaunched, NOW).map((r) => r.note)).toContain(`waiting on #${A}`);

    const closed = failed();
    closed.issues[`${P}#${A}`]!.state = 'closed';
    expect(stalls(closed, NOW)).toEqual([]);
  });

  it('says a stopped run as stopped, and one item per failure', () => {
    const s = failed();
    s.runs.a = { ...s.runs.a!, status: 'stopped' };
    // C held by its own failure instead: two stalls on the one epic.
    const c = s.runs.c!;
    s.runs.c = {
      ...c,
      result: { ...(c.result as EpicHold), paused: { by: 650, status: 'stopped', at: at(-2) } },
    };
    const list = stalls(s, NOW);
    expect(list.map((x) => [x.by.n, x.held.map((b) => b.n)])).toEqual([
      [A, [B, EPIC]],
      [650, [C]],
    ]);
    expect(heldText(list[1]!.held)).toBe(`holds #${C}`);
  });

  it("leaves a hidden project's out, as its decisions are", () => {
    const s = failed();
    s.projects[P] = project(P, true);
    expect(stalls(s, NOW)).toEqual([]);
  });
});

describe("the epic's progress in Issue focus (#167)", () => {
  it('says each sub-issue and the close-out', () => {
    const p = epicProgress(chain(), P, EPIC)!;
    expect(p.items.map((i) => [i.n, i.step, i.closeOut])).toEqual([
      [A, 'running', false],
      [B, 'blocked', false],
      [C, 'blocked', false],
      [EPIC, 'blocked', true],
    ]);
    expect(progressText(p)).toBe('1 running · 3 blocked');
  });

  it('moves with the run: merged, queued, finished and paused', () => {
    const s = chain();
    s.issues[`${P}#${A}`]!.state = 'closed';
    s.runs.a = { ...s.runs.a!, status: 'done' };
    s.runs.b = { ...s.runs.b!, status: 'queued', result: { epic: EPIC, queued: { at: 1 } } };
    s.runs.c = { ...s.runs.c!, status: 'done', result: { epic: EPIC } };
    const p = epicProgress(s, P, EPIC)!;
    expect(p.items.map((i) => i.step)).toEqual(['done', 'queued', 'review', 'blocked']);
    expect(progressText(p)).toBe('1 done · 1 to merge · 1 queued · 1 blocked');

    const f = epicProgress(failed(), P, EPIC)!;
    expect(f.items.map((i) => [i.step, i.note])).toEqual([
      ['failed', null],
      ['paused', `paused · #${A} failed`],
      ['paused', `paused · #${A} failed`],
      ['paused', `paused · #${A} failed`],
    ]);
  });

  it('is gone once nothing of the run is live', () => {
    const s = failed();
    for (const id of ['b', 'c', 'z']) s.runs[id] = { ...s.runs[id]!, status: 'stopped' };
    expect(epicProgress(s, P, EPIC)).toBeNull();
    expect(epicProgress(chain(), P, 999)).toBeNull();
  });

  it('marks an open sub-issue the run left to its own session', () => {
    const s = chain();
    delete s.runs.a;
    const p = epicProgress(s, P, EPIC)!;
    expect(p.items[0]).toMatchObject({ n: A, step: 'outside' });
  });

  it('falls back to the runs when the sub-issues have not been read', () => {
    const s = chain();
    delete s.issues[`${P}#${EPIC}`]!.subIssueLinks;
    expect(epicProgress(s, P, EPIC)!.items.map((i) => i.n)).toEqual([A, B, C, EPIC]);
  });
});

it('reads every blocked run when no project is named', () => {
  expect(blockedRuns(chain()).length).toBe(3);
});

describe('what Cancel epic run takes back (#182)', () => {
  it('counts the blocked and queued runs, and names the sessions that carry on', () => {
    expect(liveEpicRun(chain(), P, EPIC)).toEqual({ waiting: 3, carryOn: [A] });
    const s = chain();
    s.runs.b = {
      ...s.runs.b!,
      status: 'queued',
      result: { epic: EPIC, queued: { at: 1, name: 'b' } },
    };
    expect(liveEpicRun(s, P, EPIC)).toEqual({ waiting: 3, carryOn: [A] });
  });

  it('finds the paused branch behind a failure, with nothing to carry on', () => {
    expect(liveEpicRun(failed(), P, EPIC)).toEqual({ waiting: 3, carryOn: [] });
    expect(liveEpicText(EPIC, { waiting: 3, carryOn: [] })).toBe(
      `#${EPIC} is already running as an epic, and 3 runs of it still wait. Cancel the run to start it again from here.`,
    );
  });

  it('is gone once cancelled; a started session alone still holds the epic', () => {
    const s = failed();
    for (const id of ['b', 'c', 'z']) s.runs[id] = { ...s.runs[id]!, status: 'stopped' };
    expect(liveEpicRun(s, P, EPIC)).toBeNull();

    const running = chain();
    for (const id of ['b', 'c', 'z'])
      running.runs[id] = { ...running.runs[id]!, status: 'stopped' };
    expect(liveEpicRun(running, P, EPIC)).toEqual({ waiting: 0, carryOn: [A] });
    expect(liveEpicText(EPIC, { waiting: 0, carryOn: [A] })).toBe(
      `#${EPIC} is still running as an epic: #${A} carries on. It can run again once that session ends.`,
    );
    expect(liveEpicRun(chain(), P, 999)).toBeNull();
    expect(liveEpicRun(chain(), 'a/soba', EPIC)).toBeNull();
  });
});

describe('a sub-issue PR on another base (#200)', () => {
  /** A's PR, as FlintKart's #15 was: on `feature/glow-up`, named for A only by its branch. */
  const prA = (extra: Partial<PullRequest> = {}): PullRequest => ({
    projectId: P,
    n: 615,
    title: 'Physics feel pass',
    url: `https://github.com/${P}/pull/615`,
    state: 'open',
    isDraft: false,
    headRef: `worktree-signal-${A}-300e`,
    headSha: 'abc',
    baseRef: 'feature/glow-up',
    mergeable: 'mergeable',
    mergeState: 'clean',
    checks: null,
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    comments: 0,
    // GitHub leaves closingIssuesReferences empty on a non-default base.
    closes: [],
    issueN: A,
    presentation: null,
    createdAt: at(-20),
    updatedAt: at(-10),
    mergedAt: null,
    ...extra,
  });
  const onMaster = () => {
    const s = chain();
    s.projects[P] = { ...s.projects[P]!, defaultBranch: 'master' };
    s.pulls = { [`${P}#615`]: prA() };
    return s;
  };

  it('warns on the Review card while the epic run is live, and says how to retarget it', () => {
    const s = onMaster();
    const warned = offBase(s, prA());
    expect(warned).toEqual({ n: A, epic: EPIC, base: 'feature/glow-up', defaultBranch: 'master' });
    expect(offBaseText(warned!)).toBe(`merges into feature/glow-up, so #${A} won't close`);
    expect(offBaseHint(warned!, 615)).toContain('gh pr edit 615 --base master');
    expect(board(s, P, NOW).review.map((c) => [c.pr.n, c.offBase?.base ?? null])).toEqual([
      [615, 'feature/glow-up'],
    ]);
  });

  it('says nothing on the default base, once merged, or before the default branch is known', () => {
    const s = onMaster();
    expect(offBase(s, prA({ baseRef: 'master' }))).toBeNull();
    expect(offBase(s, prA({ state: 'merged' }))).toBeNull();
    expect(offBase(chain(), prA())).toBeNull();
  });

  it('says nothing without a live epic run, or for an issue outside the epic or already closed', () => {
    const s = onMaster();
    for (const id of Object.keys(s.runs)) s.runs[id] = { ...s.runs[id]!, status: 'stopped' };
    expect(offBase(s, prA())).toBeNull();

    const live = onMaster();
    expect(offBase(live, prA({ issueN: 999, headRef: 'feature/x' }))).toBeNull();
    expect(offBase(live, prA({ issueN: null, headRef: 'feature/x' }))).toBeNull();
    live.issues[`${P}#${A}`] = issue(A, { state: 'closed' });
    expect(offBase(live, prA())).toBeNull();
  });

  it('finds the sub-issue through closes too, where GitHub did link it', () => {
    expect(offBase(onMaster(), prA({ closes: [B], issueN: B }))?.n).toBe(B);
  });
});
