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
  failedText,
  heldText,
  holdingText,
  liveEpicRun,
  liveEpicText,
  offBase,
  offBaseHint,
  offBaseText,
  progressText,
  addSubsText,
  stallHint,
  stallText,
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

/**
 * A's run failed: signald paused everything behind it (#165's `pauseBehind`). Stored as runs
 * were before #202, one pause as an object, so every test on it reads the old shape too.
 */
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
    expect(s!.by).toEqual([{ n: A, title: `sub-issue ${A}`, status: 'failed' }]);
    // One sub-issue: the row already names it, so the text says only what happened (#199).
    expect(stallText(s!)).toBe('failed');
    expect(s!.epic).toEqual({ n: EPIC, title: 'Run an epic' });
    expect(s!.held.map((b) => b.n)).toEqual([B, C, EPIC]);
    expect(heldText(s!.held)).toBe(`holds #${B}, #${C} and the close-out`);
    expect(s!.days).toBeCloseTo(5 / 1440);
  });

  it('is on the Board too, in Decide, and in the Field count', () => {
    const s = failed();
    expect(board(s, P, NOW).stalls.map((x) => x.by.map((c) => c.n))).toEqual([[A]]);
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

  it('says a stopped run as stopped, in the one item for its epic run (#202)', () => {
    const s = failed();
    // C held by a stopped run of its own instead: still one stall on the one epic run.
    const c = s.runs.c!;
    s.runs.c = {
      ...c,
      result: { ...(c.result as EpicHold), paused: [{ by: 650, status: 'stopped', at: at(-2) }] },
    };
    const list = stalls(s, NOW);
    expect(list.map((x) => [x.by.map((b) => [b.n, b.status]), x.held.map((b) => b.n)])).toEqual([
      [
        [
          [A, 'failed'],
          [650, 'stopped'],
        ],
        [B, C, EPIC],
      ],
    ]);
    expect(stallText(list[0]!)).toBe(`#${A} failed, #650 stopped`);
    // The oldest pause is when it stalled.
    expect(list[0]!.since).toBe(at(-5));
  });

  it("leaves a hidden project's out, as its decisions are", () => {
    const s = failed();
    s.projects[P] = project(P, true);
    expect(stalls(s, NOW)).toEqual([]);
  });
});

describe('two sub-issues failing behind one close-out (#202)', () => {
  const D = 604;
  /**
   * FlintKart's night: A and D, a sibling not behind A, both fail. B and C wait on A alone; the
   * close-out waits on every sub-issue, so it holds both, as signald now stores them.
   */
  function twoFailed(): Snapshot {
    const s = failed();
    s.issues[`${P}#${D}`] = issue(D);
    s.issues[`${P}#${EPIC}`]!.subIssueLinks!.push({
      n: D,
      title: `sub-issue ${D}`,
      state: 'open',
      blockedBy: null,
      dependsOn: [],
    } as NonNullable<Issue['subIssueLinks']>[number]);
    s.runs.d = { ...run('d', D, 'failed', { epic: EPIC }), endedAt: at(-4) };
    const z = s.runs.z!;
    s.runs.z = {
      ...z,
      result: {
        ...hold([A, B, C, D], { closeOut: true }),
        paused: [
          { by: A, status: 'failed', at: at(-5) },
          { by: D, status: 'failed', at: at(-4) },
        ],
      },
    };
    return s;
  }

  it('is one stall naming both, and holding every run behind either', () => {
    const list = stalls(twoFailed(), NOW);
    expect(list).toHaveLength(1);
    const [s] = list;
    expect(s!.by.map((c) => [c.n, c.title, c.status])).toEqual([
      [A, `sub-issue ${A}`, 'failed'],
      [D, `sub-issue ${D}`, 'failed'],
    ]);
    expect(stallText(s!)).toBe(`#${A} and #${D} failed`);
    expect(s!.held.map((b) => b.n)).toEqual([B, C, EPIC]);
    expect(heldText(s!.held)).toBe(`holds #${B}, #${C} and the close-out`);
    expect(s!.since).toBe(at(-5));
    // One item for Chris, not two, wherever it's counted.
    expect(fieldCounts(twoFailed()).needs).toBe(1);
  });

  it("says both on the close-out's card, and only A on B and C", () => {
    const notes = Object.fromEntries(blockedRows(twoFailed(), NOW).map((r) => [r.issue.n, r.note]));
    expect(notes).toEqual({
      [B]: `paused · #${A} failed`,
      [C]: `paused · #${A} failed`,
      [EPIC]: `paused · #${A} and #${D} failed`,
    });
  });

  it('relaunching A leaves the stall standing on D, until D is answered too', () => {
    const s = twoFailed();
    s.runs.a2 = { ...run('a2', A, 'running', null), startedAt: at(-1) };
    const [left, ...rest] = stalls(s, NOW);
    expect(rest).toEqual([]);
    expect(left!.by.map((c) => c.n)).toEqual([D]);
    expect(stallText(left!)).toBe('failed');
    expect(heldText(left!.held)).toBe('holds the close-out');
    expect(blockedRows(s, NOW).find((r) => r.issue.n === B)!.note).toBe(`waiting on #${A}`);

    s.issues[`${P}#${D}`]!.state = 'closed';
    expect(stalls(s, NOW)).toEqual([]);
  });

  it('names failures in order within each status', () => {
    expect(
      failedText([
        { by: 12, status: 'failed' },
        { by: 14, status: 'stopped' },
        { by: 9, status: 'failed' },
        { by: 3, status: 'failed' },
      ]),
    ).toBe('#3, #9 and #12 failed, #14 stopped');
    expect(failedText([{ by: 9, status: 'stopped' }])).toBe('#9 stopped');
  });
});

/**
 * A's PR merged into feature/glow-up, not main (#199): GitHub left A open, and signald paused
 * what's behind it. A's session is still alive, as FlintKart #6's was after its merge.
 */
function mergedOff(): Snapshot {
  const s = chain();
  const paused = {
    by: A,
    status: 'merged' as const,
    at: at(-5),
    pr: 700,
    base: 'feature/glow-up',
    defaultRef: 'main',
  };
  for (const id of ['b', 'c', 'z']) {
    const r = s.runs[id]!;
    s.runs[id] = { ...r, result: { ...(r.result as EpicHold), paused } };
  }
  return s;
}

describe('a sub-issue merged off the default branch (#199)', () => {
  it('is a stall naming the base and the runs it holds, though its session lives on', () => {
    const s = mergedOff();
    const [stall, ...rest] = stalls(s, NOW);
    expect(rest).toEqual([]);
    expect(stall!.by).toEqual([{ n: A, title: `sub-issue ${A}`, status: 'merged' }]);
    expect(stall!.merged).toMatchObject([{ pr: 700, base: 'feature/glow-up', defaultRef: 'main' }]);
    expect(stallText(stall!)).toBe('#700 merged into feature/glow-up, not main');
    expect(heldText(stall!.held)).toBe(`holds #${B}, #${C} and the close-out`);
    expect(stallHint(stall!)).toMatch(
      /#601 is still open.*Close #601 once feature\/glow-up will reach main.*doesn't have this work yet/,
    );
    // On the Board in Decide, in Needs you's count, and on the cards it holds.
    expect(board(s, P, NOW).stalls.map((x) => x.by.map((c) => c.n))).toEqual([[A]]);
    expect(fieldCounts(s).needs).toBe(1);
    const b = blockedRuns(s).find((x) => x.n === B)!;
    expect(waitingText(b)).toBe(`paused · #${A} merged into feature/glow-up, not main`);
    expect(epicProgress(s, P, EPIC)!.items.find((i) => i.n === B)!.step).toBe('paused');
  });

  it('goes once A is closed, and only then', () => {
    const s = mergedOff();
    s.runs.a2 = { ...run('a2', A, 'running', null), startedAt: at(-1) };
    expect(stalls(s, NOW)).toHaveLength(1);
    s.issues[`${P}#${A}`]!.state = 'closed';
    expect(stalls(s, NOW)).toEqual([]);
  });

  it('keeps a failure worded as one', () => {
    const [stall] = stalls(failed(), NOW);
    expect(stall!.merged).toEqual([]);
    expect(stallText(stall!)).toBe('failed');
    expect(stallHint(stall!)).toMatch(/relaunch #601/);
  });

  it('shares one stall with a failure behind the same close-out, naming both (#202)', () => {
    const D = 604;
    const s = mergedOff();
    s.issues[`${P}#${D}`] = issue(D);
    s.runs.d = { ...run('d', D, 'failed', { epic: EPIC }), endedAt: at(-4) };
    const z = s.runs.z!;
    const merge = (z.result as { paused: object }).paused;
    s.runs.z = {
      ...z,
      result: {
        ...hold([A, B, C, D], { closeOut: true }),
        paused: [merge, { by: D, status: 'failed', at: at(-4) }],
      },
    };
    const [stall, ...rest] = stalls(s, NOW);
    expect(rest).toEqual([]);
    expect(stall!.by.map((c) => [c.n, c.status])).toEqual([
      [A, 'merged'],
      [D, 'failed'],
    ]);
    expect(stall!.merged.map((m) => m.by)).toEqual([A]);
    expect(stallText(stall!)).toBe(`#${D} failed, #${A} merged into feature/glow-up, not main`);
    expect(stallHint(stall!)).toBe(
      `Epic #${EPIC}: relaunch #${D}, or merge a fix by hand; close #${A} once feature/glow-up will reach main; or cancel the epic run`,
    );
    expect(blockedRows(s, NOW).find((r) => r.issue.n === EPIC)!.note).toBe(
      `paused · #${D} failed, #${A} merged into feature/glow-up, not main`,
    );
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

  it('names the cycle that stalls part of the run, everywhere a blocked run is said (#288)', () => {
    // B and C are in a cycle as signald found it; the close-out is held by it too.
    const s = chain();
    s.runs.b = run('b', B, 'blocked', hold([C], { stalled: [B, C] }));
    s.runs.c = run('c', C, 'blocked', hold([B], { stalled: [B, C] }));
    s.runs.z = run('z', EPIC, 'blocked', hold([A, B, C], { closeOut: true, stalled: [B, C] }));
    const p = epicProgress(s, P, EPIC)!;
    expect(p.stalled).toEqual([B, C]);
    expect(p.items.map((i) => [i.step, i.stalled])).toEqual([
      ['running', null],
      ['stalled', [B, C]],
      ['stalled', [B, C]],
      ['stalled', [B, C]],
    ]);
    expect(progressText(p)).toBe('1 running · 3 stalled');
    const said = `stalled: #${B} ↔ #${C} depend on each other`;
    expect(p.items[1]!.note).toBe(said);
    expect(blockedRows(s, NOW).map((r) => [r.note, r.stalled])).toEqual([
      [said, true],
      [said, true],
      [said, true],
    ]);
    // A failure is the more pressing word: a paused run says that first.
    const paused = [{ by: A, status: 'failed' as const, at: at(-5) }];
    expect(waitingText({ waitingOn: [`#${C}`], paused, stalled: [B, C] })).toBe(
      `paused · #${A} failed`,
    );
    // No cycle: nothing says stalled.
    expect(epicProgress(chain(), P, EPIC)!.stalled).toBeNull();
  });

  it('lists a sub-issue linked after the launch as not in this run, with a count (#291)', () => {
    const s = chain();
    const LATE = 609;
    s.runs.z = run('z', EPIC, 'blocked', hold([A, B, C], { closeOut: true, members: [A, B, C] }));
    s.issues[`${P}#${LATE}`] = issue(LATE);
    s.issues[`${P}#${EPIC}`]!.subIssueLinks!.push({
      n: LATE,
      title: `sub-issue ${LATE}`,
      state: 'open',
      blockedBy: null,
      dependsOn: [],
    } as NonNullable<Issue['subIssueLinks']>[number]);
    const p = epicProgress(s, P, EPIC)!;
    expect(p.items.map((i) => [i.n, i.step])).toEqual([
      [A, 'running'],
      [B, 'blocked'],
      [C, 'blocked'],
      [LATE, 'outside'],
      [EPIC, 'blocked'],
    ]);
    expect(p.outside).toEqual([LATE]);
    expect(p.canAdd).toBe(true);
    expect(progressText(p)).toBe('1 running · 3 blocked · 1 not in this run');
    expect(addSubsText(1)).toBe('Add 1 new sub-issue to this run');
    expect(addSubsText(80)).toBe('Add 80 new sub-issues to this run');
    // Once the close-out is released it takes nothing new.
    s.runs.z = { ...s.runs.z!, status: 'queued', result: { epic: EPIC, queued: { at: 1 } } };
    expect(epicProgress(s, P, EPIC)!.canAdd).toBe(false);
  });

  it("shows a member left to its own session by that session's run (#291)", () => {
    const s = chain();
    s.runs.z = run('z', EPIC, 'blocked', hold([A, B, C], { closeOut: true, members: [A, B, C] }));
    // A had a session of its own at launch: no run of the epic, but the close-out waits on it.
    s.runs.a = run('a', A, 'running', null);
    const p = epicProgress(s, P, EPIC)!;
    expect(p.items[0]).toMatchObject({ n: A, step: 'running' });
    expect(p.outside).toEqual([]);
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
    expect(liveEpicRun(chain(), P, EPIC)).toMatchObject({ waiting: 3, carryOn: [A] });
    const s = chain();
    s.runs.b = {
      ...s.runs.b!,
      status: 'queued',
      result: { epic: EPIC, queued: { at: 1, name: 'b' } },
    };
    expect(liveEpicRun(s, P, EPIC)).toMatchObject({ waiting: 3, carryOn: [A] });
  });

  it('finds the paused branch behind a failure, with nothing to carry on', () => {
    expect(liveEpicRun(failed(), P, EPIC)).toEqual({ waiting: 3, carryOn: [], holding: [] });
    expect(liveEpicText(EPIC, { waiting: 3, carryOn: [], holding: [] })).toBe(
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
    const live = liveEpicRun(running, P, EPIC)!;
    expect(live).toMatchObject({ waiting: 0, carryOn: [A] });
    expect(liveEpicText(EPIC, live)).toBe(
      `#${EPIC} is still running as an epic: #${A} carries on. It can run again once that session ends, or its issue closes while it sits idle; or stop it below.`,
    );
    expect(liveEpicRun(chain(), P, 999)).toBeNull();
    expect(liveEpicRun(chain(), 'a/soba', EPIC)).toBeNull();
  });
});

describe('the sessions that hold an epic run (#271)', () => {
  /** Everything but A's run waits no more: A's session alone holds the epic. */
  const holdingA = (over: Partial<Session> = {}): Snapshot => {
    const s = chain();
    for (const id of ['b', 'c', 'z']) s.runs[id] = { ...s.runs[id]!, status: 'stopped' };
    s.sessions.sa = { ...s.sessions.sa!, ...over };
    return s;
  };

  it('names each started run, its session as listed, and how long it has been so', () => {
    const s = holdingA({ status: 'idle', statusSince: at(-14 * 60) });
    expect(liveEpicRun(s, P, EPIC)).toEqual({
      waiting: 0,
      carryOn: [A],
      holding: [
        {
          n: A,
          closeOut: false,
          runId: 'a',
          sessionId: 'sa',
          status: 'idle',
          since: at(-14 * 60),
          closed: false,
        },
      ],
    });
    const [h] = liveEpicRun(s, P, EPIC)!.holding;
    expect(holdingText(h!, NOW)).toBe('idle for 14 h');
  });

  it('says a working one, one waiting on Chris, a merged one, and one no longer listed', () => {
    const working = liveEpicRun(holdingA({ statusSince: at(-12) }), P, EPIC)!.holding[0]!;
    expect(holdingText(working, NOW)).toBe('working for 12 min');
    const waiting = liveEpicRun(holdingA({ status: 'waiting', statusSince: at(-3) }), P, EPIC)!;
    expect(holdingText(waiting.holding[0]!, NOW)).toBe('waiting on you for 3 min');
    // No statusSince (a row from before #271): the time it was last seen changing.
    const old = liveEpicRun(holdingA({ seenAt: at(-40) }), P, EPIC)!.holding[0]!;
    expect(holdingText(old, NOW)).toBe('working for 40 min');
    // A's issue closed while its session still works: a close-out after the merge.
    const s = holdingA({ statusSince: at(-2) });
    s.issues[`${P}#${A}`] = { ...s.issues[`${P}#${A}`]!, state: 'closed' };
    const merged = liveEpicRun(s, P, EPIC)!.holding[0]!;
    expect(merged.closed).toBe(true);
    expect(holdingText(merged, NOW)).toBe('working for 2 min · merged, closing out');
    const gone = holdingA();
    gone.sessions = {};
    expect(holdingText(liveEpicRun(gone, P, EPIC)!.holding[0]!, NOW)).toBe('session not listed');
  });

  it('lists the close-out last, and leaves out the runs that only wait', () => {
    const s = chain();
    s.runs.z = { ...s.runs.z!, status: 'running', result: { epic: EPIC }, sessionId: 'sz' };
    const live = liveEpicRun(s, P, EPIC)!;
    expect(live.waiting).toBe(2);
    expect(live.holding.map((h) => [h.n, h.closeOut])).toEqual([
      [A, false],
      [EPIC, true],
    ]);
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
