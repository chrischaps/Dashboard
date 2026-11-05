import { epicHold, type EpicHold, type EpicPause, type MergedPause } from './launch.ts';
import { isRunLive, type Run } from './actions.ts';
import type { Snapshot } from './events.ts';
import { issueKey } from './model.ts';

// Epic runs blocked and stalled (#167), here since #250 so signald counts them for a phone's
// alerts exactly as Needs you, the Board and the Field bar do. The words for them stay with the
// web app, in routes/field/epicRuns.ts.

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
