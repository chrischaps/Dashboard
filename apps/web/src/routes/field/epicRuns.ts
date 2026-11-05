import {
  blockedRuns,
  epicHold,
  epicOf,
  isRunLive,
  issueKey,
  mergedText,
  queuedPlace,
  type BlockedRun,
  type Stall,
  type MergedPause,
  type PullRequest,
  type Run,
  type Snapshot,
} from '@signal/shared';

// Epic runs on screen (#167). signald holds a sub-issue of an epic run `blocked` until what it
// depends on has merged, and marks it `paused` by each run it depends on that failed or was
// stopped (#165), and each that merged into a branch that isn't the default (#199), every one
// kept (#202). These say where each one stands, for the Board, the Working pane, Needs you and
// the epic's Issue focus, all from the same runs, so the views can never disagree.

type Runs = Pick<Snapshot, 'runs'>;
type Issues = Pick<Snapshot, 'issues'>;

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

/** "waiting on #164", "waiting on #164, #165": what a blocked run says on its card. */
export function waitingText(b: Pick<BlockedRun, 'waitingOn' | 'paused'>): string {
  if (b.paused) return `paused · ${failedText(b.paused)}`;
  return b.waitingOn.length ? `waiting on ${b.waitingOn.join(', ')}` : 'waiting to be released';
}

export { blockedRuns, stalls } from '@signal/shared';
export type { BlockedRun, Stall, StallCause } from '@signal/shared';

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
  | 'failed'
  | 'stopped'
  | 'outside'; // open, and not one this run launched (it had a session of its own)

/** In the order the progress line says them. */
export const EPIC_STEPS: readonly EpicStep[] = [
  'done',
  'review',
  'running',
  'queued',
  'blocked',
  'paused',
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
  closeOut: boolean;
}

export interface EpicProgress {
  /** The sub-issues in the epic's order, then the close-out. */
  items: EpicItem[];
  counts: Partial<Record<EpicStep, number>>;
}

function stepOf(run: Run | undefined, closed: boolean, blocked: BlockedRun | undefined): EpicStep {
  if (closed) return 'done';
  if (!run) return 'outside';
  switch (run.status) {
    case 'blocked':
      return blocked?.paused ? 'paused' : 'blocked';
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

  const item = (n: number, title: string, closeOut: boolean): EpicItem => {
    const run = latest.get(n);
    const closed = !closeOut && state.issues[issueKey(projectId, n)]?.state === 'closed';
    const b = run ? blocked.get(run.id) : undefined;
    return {
      n,
      title,
      step: stepOf(run, closed, b),
      note: b ? waitingText(b) : null,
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
  return { items, counts };
}

/** "2 done · 1 running · 2 blocked": the progress line, in step order. */
export function progressText(p: EpicProgress): string {
  return EPIC_STEPS.filter((s) => p.counts[s])
    .map((s) => `${p.counts[s]} ${s === 'review' ? 'to merge' : s}`)
    .join(' · ');
}

/**
 * What of an epic run is live (#182), or null when none is: how many runs a cancel takes back
 * (blocked and queued, so they never start), and the sub-issues whose sessions carry on through
 * it, as signald's `cancelEpic` leaves them. While any is live, signald won't run the epic again.
 */
export interface LiveEpicRun {
  waiting: number;
  carryOn: number[];
}

export function liveEpicRun(state: Runs, projectId: string, epic: number): LiveEpicRun | null {
  const live = Object.values(state.runs).filter(
    (r) => r.projectId === projectId && epicOf(r) === epic && isRunLive(r),
  );
  if (live.length === 0) return null;
  const waits = (r: Run) => !!(epicHold(r) ?? queuedPlace(r));
  const carryOn = new Set(live.filter((r) => !waits(r) && r.issueN != null).map((r) => r.issueN!));
  return {
    waiting: live.filter(waits).length,
    carryOn: [...carryOn].sort((a, b) => a - b),
  };
}

/** "#601 carries on", "#601, #602 carry on": the sessions a cancel leaves at work. */
export const carryOnText = (carryOn: readonly number[]): string =>
  `${carryOn.map((n) => `#${n}`).join(', ')} ${carryOn.length === 1 ? 'carries' : 'carry'} on`;

/** Why Run this epic… can't start an epic that's running already, and what would let it. */
export function liveEpicText(epic: number, live: LiveEpicRun): string {
  if (live.waiting === 0)
    return `#${epic} is still running as an epic: ${carryOnText(live.carryOn)}. It can run again once ${live.carryOn.length === 1 ? 'that session ends' : 'those sessions end'}.`;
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
