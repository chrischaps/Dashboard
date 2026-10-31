import {
  epicHold,
  epicOf,
  isRunLive,
  issueKey,
  queuedPlace,
  type EpicHold,
  type PullRequest,
  type Run,
  type Snapshot,
} from '@signal/shared';

// Epic runs on screen (#167). signald holds a sub-issue of an epic run `blocked` until what it
// depends on has merged, and marks it `paused` when a run it depends on failed or was stopped
// (#165). These say where each one stands, for the Board, the Working pane, Needs you and the
// epic's Issue focus, all from the same runs, so the views can never disagree.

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
  /** The failure that holds its branch, while that failure still stands; else null. */
  paused: { by: number; status: 'failed' | 'stopped'; at: string } | null;
  /** When it was created, which is when the epic run started. */
  since: string;
}

/**
 * A pause still stands while the run that failed is the last word on its issue: the issue is
 * open and nothing live works on it. Chris relaunching it, or closing it, answers the pause, and
 * signald's release carries the branch on from there by itself.
 */
function pauseStands(hold: EpicHold, projectId: string, state: Runs & Issues): boolean {
  const by = hold.paused?.by;
  if (by == null) return false;
  if (state.issues[issueKey(projectId, by)]?.state === 'closed') return false;
  return !Object.values(state.runs).some(
    (r) => r.projectId === projectId && r.issueN === by && isRunLive(r),
  );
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
      paused: hold.paused && pauseStands(hold, run.projectId, state) ? hold.paused : null,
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

/** "waiting on #164", "waiting on #164, #165": what a blocked run says on its card. */
export function waitingText(b: Pick<BlockedRun, 'waitingOn' | 'paused'>): string {
  if (b.paused) return `paused · #${b.paused.by} ${b.paused.status}`;
  return b.waitingOn.length ? `waiting on ${b.waitingOn.join(', ')}` : 'waiting to be released';
}

/**
 * A sub-issue of an epic run that failed or was stopped, with the runs behind it it holds: a
 * decision waiting (#167). Chris relaunches it, fixes and merges it by hand (the branch then
 * carries on by itself), or cancels the epic run.
 */
export interface Stall {
  key: string;
  projectId: string;
  projectName: string;
  epic: { n: number; title: string | null };
  /** The sub-issue whose run ended without merging. */
  by: { n: number; title: string | null; status: 'failed' | 'stopped' };
  /** The blocked runs it holds, sub-issues first, the close-out last. */
  held: BlockedRun[];
  /** When it paused them. */
  since: string;
  days: number;
}

const DAY = 86_400_000;

/**
 * Every stalled branch across the registered repos, oldest first. Hidden projects are left out,
 * as their decisions are (#154). One per failure, however many runs it holds.
 */
export function stalls(state: Snapshot, now = Date.now()): Stall[] {
  const out = new Map<string, Stall>();
  for (const b of blockedRuns(state)) {
    if (!b.paused) continue;
    const project = state.projects[b.projectId];
    if (!project || project.hidden) continue;
    const key = `${b.projectId}#${b.hold.epic}:${b.paused.by}`;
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
        by: {
          n: b.paused.by,
          title: state.issues[issueKey(b.projectId, b.paused.by)]?.title ?? null,
          status: b.paused.status,
        },
        held: [],
        since: b.paused.at,
        days: 0,
      };
      out.set(key, stall);
    }
    stall.held.push(b);
    if (b.paused.at < stall.since) stall.since = b.paused.at;
  }
  const list = [...out.values()];
  for (const s of list) {
    s.held.sort((a, b) => Number(!!a.hold.closeOut) - Number(!!b.hold.closeOut) || a.n - b.n);
    s.days = Math.max(0, (now - Date.parse(s.since)) / DAY);
  }
  return list.sort(
    (a, b) =>
      a.since.localeCompare(b.since) ||
      a.projectName.localeCompare(b.projectName) ||
      a.by.n - b.by.n,
  );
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
  pr: Pick<PullRequest, 'projectId' | 'state' | 'baseRef' | 'issueN' | 'closes'>,
): OffBase | null {
  if (pr.state !== 'open') return null;
  const defaultBranch = state.projects[pr.projectId]?.defaultBranch;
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
