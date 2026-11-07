import {
  cycleText,
  epicHold,
  epicMembers,
  epicOf,
  isRunLive,
  issueKey,
  mergedText,
  queuedPlace,
  type EpicHold,
  type EpicPause,
  type MergedPause,
  type PullRequest,
  type Run,
  type SessionStatus,
  type Snapshot,
} from '../index.ts';

// Epic runs on screen (#167). signald holds a sub-issue of an epic run `blocked` until what it
// depends on has merged, and marks it `paused` by each run it depends on that failed or was
// stopped (#165), and each that merged into a branch that isn't the default (#199), every one
// kept (#202). These say where each one stands, for the Board, the Working pane, Needs you and
// the epic's Issue focus, all from the same runs, so the views can never disagree.

type Runs = Pick<Snapshot, 'runs'>;
type Issues = Pick<Snapshot, 'issues'>;

/** A run waiting on the graph: it holds no slot and spawns nothing until its blockers close. */
export interface BlockedRun {
  key: string;
  run: Run;
  hold: EpicHold;
  projectId: string;
  /** The issue it will work on: a sub-issue, or the epic itself for the close-out. */
  n: number;
  title: string;
  /** What it waits on now: `#12`, and `owner/repo#3` for blockers in another repo. */
  waitingOn: string[];
  /**
   * The failures, and merges off default (#199), that hold its branch and still stand, by issue
   * number (#202); null when none does. Answering one leaves the others standing.
   */
  paused: EpicPause[] | null;
  /**
   * The dependency cycle it's in or behind (#288), lowest first; null when none holds it. It
   * never starts by itself while this stands: Chris breaks the cycle on GitHub.
   */
  stalled: number[] | null;
  /** When it was created, which is when the epic run started. */
  since: string;
}

/**
 * A pause still stands while the run that failed is the last word on its issue: the issue is
 * open and nothing live works on it. Chris relaunching it, or closing it, answers the pause, and
 * signald's release carries the branch on from there by itself. A merge off the default branch
 * (#199) stands while its issue is open, whatever runs: the session that merged it is often
 * still alive, and its work is done.
 */
function pauseStands(p: EpicPause, projectId: string, state: Runs & Issues): boolean {
  if (state.issues[issueKey(projectId, p.by)]?.state === 'closed') return false;
  if (p.status === 'merged') return true;
  return !Object.values(state.runs).some(
    (r) => r.projectId === projectId && r.issueN === p.by && isRunLive(r),
  );
}

function standing(hold: EpicHold, projectId: string, state: Runs & Issues): EpicPause[] | null {
  const stand = (hold.paused ?? [])
    .filter((p) => pauseStands(p, projectId, state))
    .sort((a, b) => a.by - b.by);
  return stand.length ? stand : null;
}

/** What `failedText` needs of a pause. */
export type PauseLike =
  | { by: number; status: 'failed' | 'stopped' }
  | Pick<MergedPause, 'by' | 'status' | 'base' | 'defaultRef'>;

/**
 * "#9 failed", "#9 and #12 failed", "#9 and #12 failed, #14 stopped", and a merge off default as
 * "#6 merged into feature/glow-up, not master": every pause, in issue order within each kind
 * (#202).
 */
export function failedText(by: readonly PauseLike[]): string {
  const ended = (['failed', 'stopped'] as const).flatMap((status) => {
    const ns = by
      .filter((p) => p.status === status)
      .map((p) => p.by)
      .sort((a, b) => a - b)
      .map((n) => `#${n}`);
    return ns.length ? [`${listText(ns)} ${status}`] : [];
  });
  const merged = by
    .flatMap((p) => (p.status === 'merged' ? [p] : []))
    .sort((a, b) => a.by - b.by)
    .map((p) => `#${p.by} merged into ${p.base}, not ${p.defaultRef}`);
  return [...ended, ...merged].join(', ');
}

/** "a", "a and b", "a, b and c". */
function listText(parts: readonly string[]): string {
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

/** Every blocked epic run, in one project when `projectId` is given; oldest first, then by issue. */
export function blockedRuns(state: Runs & Issues, projectId?: string): BlockedRun[] {
  const out: BlockedRun[] = [];
  for (const run of Object.values(state.runs)) {
    const hold = epicHold(run);
    if (!hold || !run.projectId || (projectId && run.projectId !== projectId)) continue;
    const n = run.issueN ?? hold.epic;
    out.push({
      key: run.id,
      run,
      hold,
      projectId: run.projectId,
      n,
      title: state.issues[issueKey(run.projectId, n)]?.title ?? hold.name,
      waitingOn: [...hold.blockedBy.map((b) => `#${b}`), ...(hold.elsewhere ?? [])],
      paused: standing(hold, run.projectId, state),
      stalled: hold.stalled?.length ? hold.stalled : null,
      since: run.startedAt,
    });
  }
  return out.sort(
    (a, b) =>
      a.since.localeCompare(b.since) ||
      Number(!!a.hold.closeOut) - Number(!!b.hold.closeOut) ||
      a.n - b.n,
  );
}

/**
 * "waiting on #164", "waiting on #164, #165": what a blocked run says on its card. One held by a
 * cycle says so (#288), "stalled: #313 ↔ #317 depend on each other", since what it waits on
 * would never close.
 */
export function waitingText(
  b: Pick<BlockedRun, 'waitingOn' | 'paused'> & Partial<Pick<BlockedRun, 'stalled'>>,
): string {
  if (b.paused) return `paused · ${failedText(b.paused)}`;
  if (b.stalled) return `stalled: ${cycleText(b.stalled)}`;
  return b.waitingOn.length ? `waiting on ${b.waitingOn.join(', ')}` : 'waiting to be released';
}

/** A sub-issue that holds a stalled epic run, as a stall names it. */
export interface StallCause {
  n: number;
  title: string | null;
  status: EpicPause['status'];
}

/**
 * An epic run stalled behind the sub-issues that hold it, with the runs they hold: a decision
 * waiting (#167). A sub-issue whose run failed or was stopped, Chris relaunches, or fixes and
 * merges by hand (the branch then carries on by itself). One whose PR merged off the default
 * branch (#199, `merged`) stays open, and Chris closes it once he's sure the work reaches the
 * default branch some other way. Or he cancels the epic run. Every one behind the one close-out
 * is in the one stall (#202), so answering the first never leaves a second one unseen.
 */
export interface Stall {
  key: string;
  projectId: string;
  projectName: string;
  epic: { n: number; title: string | null };
  /** The sub-issues that hold it, by number. Never empty. */
  by: StallCause[];
  /** Those of `by` merged off the default branch: each PR, its base, and the default. */
  merged: MergedPause[];
  /** The blocked runs they hold, sub-issues first, the close-out last. */
  held: BlockedRun[];
  /** When the first of them paused anything. */
  since: string;
  days: number;
}

const DAY = 86_400_000;

/**
 * Every stalled epic run across the registered repos, oldest first. Hidden projects are left out,
 * as their decisions are (#154). One per epic run, however many failures and runs it holds: the
 * close-out waits on every sub-issue, so each failure of one epic run holds it.
 */
export function stalls(state: Snapshot, now = Date.now()): Stall[] {
  const out = new Map<
    string,
    Stall & { causes: Map<number, StallCause>; merges: Map<number, MergedPause> }
  >();
  for (const b of blockedRuns(state)) {
    if (!b.paused) continue;
    const project = state.projects[b.projectId];
    if (!project || project.hidden) continue;
    const key = `${b.projectId}#${b.hold.epic}`;
    let stall = out.get(key);
    if (!stall) {
      stall = {
        key,
        projectId: b.projectId,
        projectName: project.name,
        epic: {
          n: b.hold.epic,
          title: state.issues[issueKey(b.projectId, b.hold.epic)]?.title ?? null,
        },
        by: [],
        causes: new Map(),
        merged: [],
        merges: new Map(),
        held: [],
        since: b.paused[0]!.at,
        days: 0,
      };
      out.set(key, stall);
    }
    stall.held.push(b);
    for (const p of b.paused) {
      if (!stall.causes.has(p.by))
        stall.causes.set(p.by, {
          n: p.by,
          title: state.issues[issueKey(b.projectId, p.by)]?.title ?? null,
          status: p.status,
        });
      if (p.status === 'merged' && !stall.merges.has(p.by)) stall.merges.set(p.by, p);
      if (p.at < stall.since) stall.since = p.at;
    }
  }
  const list: Stall[] = [...out.values()].map(({ causes, merges, ...s }) => ({
    ...s,
    by: [...causes.values()].sort((a, b) => a.n - b.n),
    merged: [...merges.values()].sort((a, b) => a.by - b.by),
    held: s.held.sort((a, b) => Number(!!a.hold.closeOut) - Number(!!b.hold.closeOut) || a.n - b.n),
    days: Math.max(0, (now - Date.parse(s.since)) / DAY),
  }));
  return list.sort(
    (a, b) =>
      a.since.localeCompare(b.since) ||
      a.projectName.localeCompare(b.projectName) ||
      a.epic.n - b.epic.n,
  );
}

/**
 * What happened, on the row. One sub-issue: "failed", or "#15 merged into feature/glow-up, not
 * master" (#199), since the row already names it. Several (#202): each by number, "#9 and #12
 * failed, #6 merged into feature/glow-up, not master".
 */
export function stallText(s: Pick<Stall, 'by' | 'merged'>): string {
  const [one] = s.by;
  if (s.by.length === 1 && one) return s.merged[0] ? mergedText(s.merged[0]) : one.status;
  const merged = new Map(s.merged.map((m) => [m.by, m]));
  return failedText(
    s.by.map((c): PauseLike => {
      const m = merged.get(c.n);
      return m ?? { by: c.n, status: c.status as 'failed' | 'stopped' };
    }),
  );
}

/** What the row's hint says can be done about it. */
export function stallHint(s: Pick<Stall, 'by' | 'merged' | 'epic'>): string {
  const [one] = s.by;
  const [merge] = s.merged;
  if (s.by.length === 1 && one && merge)
    return `Epic #${s.epic.n}: #${one.n} is still open, since GitHub closes an issue only on a merge into ${merge.defaultRef}. Close #${one.n} once ${merge.base} will reach ${merge.defaultRef}: the runs behind it then start from ${merge.defaultRef}, which doesn't have this work yet`;
  const merged = new Set(s.merged.map((m) => m.by));
  const ended = s.by.filter((c) => !merged.has(c.n)).map((c) => `#${c.n}`);
  const ways = [
    ...(ended.length ? [`relaunch ${listText(ended)}, or merge a fix by hand`] : []),
    ...s.merged.map((m) => `close #${m.by} once ${m.base} will reach ${m.defaultRef}`),
  ];
  return `Epic #${s.epic.n}: ${ways.join('; ')}; or cancel the epic run`;
}

/**
 * How a sub-issue's run in an epic run ended, read from its newest run of that epic (#203): what
 * a stall says in words, beside the Relaunch button.
 */
export interface Failure {
  n: number;
  status: 'failed' | 'stopped';
  /** What claude or signald said, as they said it (`result.error`); null when nothing was. */
  error: string | null;
  /** Whether a session had started. A launch refused at once (FlintKart's #9) never had one. */
  started: boolean;
}

/**
 * Sub-issue `n`'s newest run of the epic, when it ended failed or stopped; null when its newest
 * run is anything else (live again after a relaunch, done, or none at all).
 */
export function failureOf(state: Runs, projectId: string, epic: number, n: number): Failure | null {
  let last: Run | undefined;
  for (const r of Object.values(state.runs)) {
    if (r.projectId !== projectId || r.issueN !== n || epicOf(r) !== epic) continue;
    if (!last || r.startedAt > last.startedAt || (r.startedAt === last.startedAt && r.id > last.id))
      last = r;
  }
  if (!last || (last.status !== 'failed' && last.status !== 'stopped')) return null;
  const r = last.result as { error?: unknown } | null;
  const error = r && typeof r === 'object' && typeof r.error === 'string' ? r.error.trim() : '';
  return { n, status: last.status, error: error || null, started: !!last.sessionId };
}

/** claude's words as the end of a sentence: one line, with a full stop if it has none. */
const sentence = (words: string): string => {
  const line = words.replace(/\s+/g, ' ').trim();
  return /[.!?…]["')\]]*$/.test(line) ? line : `${line}.`;
};

/**
 * "The launch of #9 failed: Couldn't reach the background service…": what happened, said as a
 * sentence a person can act on, with claude's own words kept as they were (#203).
 */
export function failureText(f: Failure): string {
  if (f.status === 'stopped')
    return f.started
      ? `#${f.n}'s session was stopped before its work merged.`
      : `#${f.n} was taken off the run before it started.`;
  const what = f.started ? `#${f.n}'s session` : `The launch of #${f.n}`;
  return f.error
    ? `${what} failed: ${sentence(f.error)}`
    : `${what} failed, and said nothing about why.`;
}

/** "holds #165, #166 and the close-out": what a stall keeps from starting. */
export function heldText(held: readonly Pick<BlockedRun, 'n' | 'hold'>[]): string {
  const subs = held.filter((b) => !b.hold.closeOut).map((b) => `#${b.n}`);
  const closeOut = held.some((b) => b.hold.closeOut);
  const parts = closeOut ? [...subs, 'the close-out'] : subs;
  if (parts.length === 0) return 'holds nothing';
  const last = parts.pop()!;
  return `holds ${parts.length ? `${parts.join(', ')} and ${last}` : last}`;
}

/** Where one sub-issue of an epic run stands. */
export type EpicStep =
  | 'done' // closed: merged, or closed by hand
  | 'review' // its session finished; its PR waits for Chris to merge
  | 'running'
  | 'queued' // released, waiting for a slot
  | 'blocked' // waiting on what it depends on
  | 'paused' // behind a failure
  | 'stalled' // in a dependency cycle, or behind one (#288)
  | 'failed'
  | 'stopped'
  | 'outside'; // open, and not in this run: linked to the epic after it launched (#291)

/** In the order the progress line says them. */
export const EPIC_STEPS: readonly EpicStep[] = [
  'done',
  'review',
  'running',
  'queued',
  'blocked',
  'paused',
  'stalled',
  'failed',
  'stopped',
  'outside',
];

export interface EpicItem {
  n: number;
  title: string;
  step: EpicStep;
  /** Blocked or paused: what it waits on, as its card says it. */
  note: string | null;
  /** Stalled (#288): the cycle it's in or behind, as `BlockedRun.stalled`; else null. */
  stalled: number[] | null;
  closeOut: boolean;
}

export interface EpicProgress {
  /** The sub-issues in the epic's order, then the close-out. */
  items: EpicItem[];
  counts: Partial<Record<EpicStep, number>>;
  /**
   * The dependency cycle that holds part of the run (#288), lowest first, as its blocked runs
   * name it; null when none does. The close-out's comes first: it's held by any.
   */
  stalled: number[] | null;
  /**
   * The open sub-issues not in this run (#291), in the epic's order: linked after it launched,
   * often a follow-up one of its sessions filed. The close-out doesn't wait on them.
   */
  outside: number[];
  /** Whether they can still join: only while the close-out is blocked, waiting on the run. */
  canAdd: boolean;
}

function stepOf(run: Run | undefined, closed: boolean, blocked: BlockedRun | undefined): EpicStep {
  if (closed) return 'done';
  if (!run) return 'outside';
  switch (run.status) {
    case 'blocked':
      return blocked?.paused ? 'paused' : blocked?.stalled ? 'stalled' : 'blocked';
    case 'queued':
      return 'queued';
    case 'running':
      return 'running';
    case 'done':
      return 'review';
    default: {
      const r = run.result as { skipped?: unknown } | null;
      return r?.skipped ? 'done' : run.status;
    }
  }
}

/**
 * How far an epic run has come, for the epic's Issue focus: each sub-issue's step, and the
 * close-out's. Null while no run of it is live: nothing launched it, it finished, or it was
 * cancelled, which is when the cards go too.
 */
export function epicProgress(
  state: Runs & Issues,
  projectId: string,
  epic: number,
): EpicProgress | null {
  const mine = Object.values(state.runs)
    .filter((r) => r.projectId === projectId && epicOf(r) === epic)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id));
  if (!mine.some(isRunLive)) return null;
  // The newest run per issue is the one that says where it stands.
  const latest = new Map<number, Run>();
  for (const r of mine) if (r.issueN != null && !latest.has(r.issueN)) latest.set(r.issueN, r);
  const blocked = new Map(
    blockedRuns(state, projectId)
      .filter((b) => b.hold.epic === epic)
      .map((b) => [b.run.id, b]),
  );

  const links = state.issues[issueKey(projectId, epic)]?.subIssueLinks;
  const subs = links?.length
    ? links.map((l) => ({ n: l.n, title: l.title }))
    : [...latest.keys()]
        .filter((n) => n !== epic)
        .sort((a, b) => a - b)
        .map((n) => ({ n, title: state.issues[issueKey(projectId, n)]?.title ?? `#${n}` }));

  // In the run (#291): what the close-out waits on. A member with no run of the epic had a
  // session of its own at launch, and is shown by its newest run.
  const all = Object.values(state.runs);
  const members = epicMembers(all, projectId, epic);
  const own = (n: number): Run | undefined =>
    all
      .filter((r) => r.projectId === projectId && r.kind === 'agent' && r.issueN === n)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id))[0];
  const item = (n: number, title: string, closeOut: boolean): EpicItem => {
    const run = latest.get(n) ?? (members.has(n) ? own(n) : undefined);
    const closed = !closeOut && state.issues[issueKey(projectId, n)]?.state === 'closed';
    const b = run ? blocked.get(run.id) : undefined;
    return {
      n,
      title,
      step: stepOf(run, closed, b),
      note: b ? waitingText(b) : null,
      stalled: b && !b.paused ? b.stalled : null,
      closeOut,
    };
  };
  const items = subs.map((s) => item(s.n, s.title, false));
  // The close-out runs `/close-epic n` where that skill is, and is asked in words elsewhere.
  const closer = latest.get(epic);
  if (closer)
    items.push(
      item(epic, closer.args.at(-1)?.startsWith('/') ? `/close-epic ${epic}` : 'close-out', true),
    );
  const counts: Partial<Record<EpicStep, number>> = {};
  for (const i of items) counts[i.step] = (counts[i.step] ?? 0) + 1;
  const held = [...blocked.values()].sort(
    (a, b) => Number(!!b.hold.closeOut) - Number(!!a.hold.closeOut) || a.n - b.n,
  );
  const stalled = held.find((b) => b.stalled)?.stalled ?? null;
  const outside = items.filter((i) => i.step === 'outside').map((i) => i.n);
  const canAdd = !!closer && !!epicHold(closer)?.closeOut;
  return { items, counts, stalled, outside, canAdd };
}

/** How the progress line says a step, where its name alone isn't plain. */
const STEP_COUNT: Partial<Record<EpicStep, string>> = {
  review: 'to merge',
  outside: 'not in this run',
};

/** "2 done · 1 running · 2 blocked · 3 not in this run": the progress line, in step order. */
export function progressText(p: Pick<EpicProgress, 'counts'>): string {
  return EPIC_STEPS.filter((s) => p.counts[s])
    .map((s) => `${p.counts[s]} ${STEP_COUNT[s] ?? s}`)
    .join(' · ');
}

/** "Add 3 new sub-issues to this run": the epic-run section's button (#291). */
export const addSubsText = (n: number): string =>
  `Add ${n === 1 ? '1 new sub-issue' : `${n} new sub-issues`} to this run`;

/**
 * What of an epic run is live (#182), or null when none is: how many runs a cancel takes back
 * (blocked and queued, so they never start), and the sub-issues whose sessions carry on through
 * it, as signald's `cancelEpic` leaves them. While any is live, signald won't run the epic again.
 */
export interface LiveEpicRun {
  waiting: number;
  carryOn: number[];
  /**
   * The started runs that hold the epic, one per sub-issue in `carryOn` (#271), with their
   * sessions as the sessions collector last listed them: what Run this epic… and the epic's
   * Issue focus offer to stop, one at a time. A sub-issue that closed while its session rested
   * isn't here, as signald ends its run (`doneOnClose`).
   */
  holding: HoldingSession[];
}

/** A session that holds an epic run (#271): its sub-issue, and how long it has been as it is. */
export interface HoldingSession {
  n: number;
  /** The close-out's run: `n` is the epic itself. */
  closeOut: boolean;
  runId: string;
  /** Null while the run waits for `claude agents` to list it, or on a run with no session. */
  sessionId: string | null;
  /** Null when the session isn't listed (it may have ended a moment ago, or runs elsewhere). */
  status: SessionStatus | null;
  /** When it last changed status (`statusSince`, else when it was last seen changing). */
  since: string | null;
  /** Its sub-issue has closed, so its work merged: what it does now is a close-out. */
  closed: boolean;
}

export function liveEpicRun(
  state: Runs & Partial<Pick<Snapshot, 'sessions' | 'issues'>>,
  projectId: string,
  epic: number,
): LiveEpicRun | null {
  const live = Object.values(state.runs).filter(
    (r) => r.projectId === projectId && epicOf(r) === epic && isRunLive(r),
  );
  if (live.length === 0) return null;
  const waits = (r: Run) => !!(epicHold(r) ?? queuedPlace(r));
  const started = live.filter((r) => !waits(r) && r.issueN != null);
  const carryOn = new Set(started.map((r) => r.issueN!));
  const holding = started
    .map((r): HoldingSession => {
      const s = r.sessionId ? state.sessions?.[r.sessionId] : undefined;
      return {
        n: r.issueN!,
        closeOut: r.issueN === epic,
        runId: r.id,
        sessionId: r.sessionId,
        status: s?.status ?? null,
        since: s ? (s.statusSince ?? s.seenAt) : null,
        closed: state.issues?.[issueKey(projectId, r.issueN!)]?.state === 'closed',
      };
    })
    .sort((a, b) => Number(a.closeOut) - Number(b.closeOut) || a.n - b.n);
  return {
    waiting: live.filter(waits).length,
    carryOn: [...carryOn].sort((a, b) => a - b),
    holding,
  };
}

/**
 * "working for 12 min", "idle for 14 h", "waiting on you for 3 min": a holding session's line, its
 * status and how long it has held it. "not listed" for one the sessions collector doesn't see.
 */
export function holdingText(h: Pick<HoldingSession, 'status' | 'since' | 'closed'>, now: number) {
  if (!h.status) return 'session not listed';
  const word =
    h.status === 'working'
      ? 'working'
      : h.status === 'waiting'
        ? 'waiting on you'
        : h.status === 'idle'
          ? 'idle'
          : h.status;
  const age = h.since ? ` for ${since(now - Date.parse(h.since))}` : '';
  const why = h.closed ? ' · merged, closing out' : '';
  return `${word}${age}${why}`;
}

/** `40 s`, `12 min`, `14 h`, `2 d`. */
const since = (ms: number): string => {
  const m = Math.max(0, ms);
  if (m < 60_000) return `${Math.floor(m / 1000)} s`;
  if (m < 3_600_000) return `${Math.floor(m / 60_000)} min`;
  if (m < 86_400_000) return `${Math.floor(m / 3_600_000)} h`;
  return `${Math.floor(m / 86_400_000)} d`;
};

/** "#601 carries on", "#601, #602 carry on": the sessions a cancel leaves at work. */
export const carryOnText = (carryOn: readonly number[]): string =>
  `${carryOn.map((n) => `#${n}`).join(', ')} ${carryOn.length === 1 ? 'carries' : 'carry'} on`;

/** Why Run this epic… can't start an epic that's running already, and what would let it. */
export function liveEpicText(epic: number, live: LiveEpicRun): string {
  if (live.waiting === 0) {
    const one = live.carryOn.length === 1;
    return `#${epic} is still running as an epic: ${carryOnText(live.carryOn)}. It can run again once ${one ? 'that session ends, or its issue closes while it sits' : 'those sessions end, or their issues close while they sit'} idle; or stop ${one ? 'it' : 'them'} below.`;
  }
  const waits =
    live.waiting === 1 ? '1 run of it still waits' : `${live.waiting} runs of it still wait`;
  return `#${epic} is already running as an epic, and ${waits}. Cancel the run to start it again from here.`;
}

/**
 * An open PR of an epic run's sub-issue that merges into a branch other than the default (#200).
 * GitHub closes an issue only on a merge into the default branch, and an epic run releases what
 * waits on a sub-issue only once it closes, so this PR's merge would leave its dependants waiting
 * with no sign. FlintKart's #15 merged into `feature/glow-up` that way, and #10 never started.
 */
export interface OffBase {
  /** The sub-issue the PR is for, still open. */
  n: number;
  /** The epic whose run waits on it. */
  epic: number;
  /** Where the PR merges now. */
  base: string;
  /** Where it must merge for the run to go on. */
  defaultBranch: string;
}

/**
 * The warning for one PR, or null. Only while an epic run of the issue's epic is live: a repo
 * that merges into a release branch on purpose is warned only where the run really waits on the
 * default branch. Nothing before the GitHub collector has named the default branch.
 */
export function offBase(
  state: Pick<Snapshot, 'runs' | 'issues' | 'projects'>,
  pr: Pick<PullRequest, 'projectId' | 'state' | 'baseRef' | 'issueN' | 'closes' | 'defaultRef'>,
): OffBase | null {
  if (pr.state !== 'open') return null;
  const defaultBranch = state.projects[pr.projectId]?.defaultBranch ?? pr.defaultRef;
  if (!defaultBranch || pr.baseRef === defaultBranch) return null;
  const mine = new Set([...pr.closes, ...(pr.issueN != null ? [pr.issueN] : [])]);
  if (mine.size === 0) return null;
  for (const epic of Object.values(state.issues)) {
    if (epic.projectId !== pr.projectId || epic.state !== 'open') continue;
    const sub = epic.subIssueLinks?.find(
      (l) =>
        mine.has(l.n) &&
        l.state === 'open' &&
        state.issues[issueKey(pr.projectId, l.n)]?.state !== 'closed',
    );
    if (sub && liveEpicRun(state, pr.projectId, epic.n))
      return { n: sub.n, epic: epic.n, base: pr.baseRef, defaultBranch };
  }
  return null;
}

/** "merges into feature/glow-up, so #6 won't close": the Review card's and PR focus's line. */
export const offBaseText = (o: OffBase): string => `merges into ${o.base}, so #${o.n} won't close`;

/** What the warning means, and the one command that clears it. */
export const offBaseHint = (o: OffBase, pr: number): string =>
  `Only a merge into ${o.defaultBranch} closes #${o.n}, and epic #${o.epic}'s run waits on that ` +
  `to start what depends on it. Retarget the PR first: gh pr edit ${pr} --base ${o.defaultBranch}`;
