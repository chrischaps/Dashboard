// What the Sweep panel (#28) draws, worked out from a `SweepPlan` (skills/sweep/result.schema.json)
// without React: the drive bar, the strips by kind, the RAM bars, each row's evidence chips,
// and what a set of ticked items would free. The daemon has already checked the plan against
// the schema; `asPlan` only makes sure it is one before the panel trusts its shape.

import {
  SWEEP_EXECUTES,
  asSweepPlan,
  sweepRuns,
  sweepRunsByYes,
  trimOf,
  type SweepItem,
  type SweepKind,
  type SweepPlan,
  type SweepVerdict,
} from '@signal/shared';
import { formatBytes } from '../../../routes/project/sessions/model';

// The plan's types moved to @signal/shared with #29, where the daemon reads them too.
export type { SweepItem, SweepPlan };
export type Verdict = SweepVerdict;
export type Kind = SweepKind;

export const asPlan = asSweepPlan;

/**
 * An item Sweep itself can run: safe and not one the user does by hand (a desktop session), or
 * build output or a cold project cache held at review, whose only cost is a rebuild, a reimport
 * or an install (#321, #353). A review worktree or session
 * holds work, so Sweep never offers it (skills/sweep/SKILL.md, step 3); its row shows the
 * evidence and the command for the user to run themselves. signald refuses the same.
 */
export const tickable = (i: SweepItem): boolean =>
  (sweepRuns(i) && SWEEP_EXECUTES.includes(i.kind)) || sweepRunsByYes(i);

/**
 * Every safe item Sweep can run is ticked to begin with; review build output waits for a yes.
 * So do branches, safe as they are (#337): they free no space, there can be hundreds, and those
 * on origin are shared with the other machines. Their group ticks a repo's at once.
 */
export function defaultTicks(plan: SweepPlan): Set<string> {
  return new Set(
    plan.items
      .filter((i) => tickable(i) && i.verdict === 'safe' && i.kind !== 'branch')
      .map((i) => i.id),
  );
}

/**
 * The trims whose whole target/ is ticked (#352). Taking the target/ takes its `incremental/` too,
 * so such a trim goes with it whatever its own tick or verdict: its box is ticked and disabled, its
 * bytes count, and its id isn't sent.
 */
export function coveredTrims(plan: SweepPlan, ticked: ReadonlySet<string>): Set<string> {
  const whole = new Set(plan.items.filter((i) => ticked.has(i.id) && tickable(i)).map((i) => i.id));
  return new Set(plan.items.filter((i) => whole.has(trimOf(i) ?? '')).map((i) => i.id));
}

/** What a sweep of these ticks asks for, by id. */
export function idsToSweep(plan: SweepPlan, ticked: ReadonlySet<string>): string[] {
  const covered = coveredTrims(plan, ticked);
  return plan.items
    .filter((i) => tickable(i) && ticked.has(i.id) && !covered.has(i.id))
    .map((i) => i.id);
}

export interface Selection {
  count: number;
  bytes: number;
  ramBytes: number;
  /** Of `count`, the build output held at review that the user ticked (#321). */
  review: number;
  /** Of `count`, the cold Unity Library and node_modules folders, always at review (#353). */
  projects: number;
  /** Of `count`, the target/ folders that lose only their `incremental/` (#352). */
  trims: number;
  /** Of `count`, the branches, and of those the ones on origin (#337). */
  branches: number;
  onOrigin: number;
}

export function selectionOf(plan: SweepPlan, ticked: ReadonlySet<string>): Selection {
  const out = {
    count: 0,
    bytes: 0,
    ramBytes: 0,
    review: 0,
    projects: 0,
    trims: 0,
    branches: 0,
    onOrigin: 0,
  };
  const covered = coveredTrims(plan, ticked);
  for (const i of plan.items) {
    if (covered.has(i.id)) {
      // Part of its target/, which is counted on its own.
      out.bytes += i.sizeBytes ?? 0;
      continue;
    }
    if (!ticked.has(i.id) || !tickable(i)) continue;
    out.count++;
    if (i.kind === 'target-trim') out.trims++;
    if (i.kind === 'project-cache') out.projects++;
    else if (i.verdict === 'review') out.review++;
    if (i.kind === 'branch') {
      out.branches++;
      if (i.evidence.where === 'origin') out.onOrigin++;
    }
    out.bytes += i.sizeBytes ?? 0;
    out.ramBytes += i.ramBytes ?? 0;
  }
  return out;
}

const bytesOf = (items: SweepItem[]) => items.reduce((n, i) => n + (i.sizeBytes ?? 0), 0);

/**
 * The drive as one bar, left to right: what stays used, what the ticked items free, what the
 * review items hold, and the free space now. Widths are bytes; they add to the drive's total.
 */
export interface DriveBar {
  used: number;
  ticked: number;
  review: number;
  free: number;
  freeAfter: number;
}

export function driveBar(plan: SweepPlan, ticked: ReadonlySet<string>): DriveBar {
  const sel = selectionOf(plan, ticked).bytes;
  // A ticked review item is in `sel`, so it leaves the review segment (#321).
  const review = bytesOf(
    plan.items.filter((i) => i.verdict === 'review' && !(ticked.has(i.id) && tickable(i))),
  );
  const { usedBytes, freeBytes } = plan.disk;
  const tick = Math.min(sel, usedBytes);
  const rev = Math.min(review, usedBytes - tick);
  return {
    used: usedBytes - tick - rev,
    ticked: tick,
    review: rev,
    free: freeBytes,
    freeAfter: freeBytes + tick,
  };
}

export const KIND_LABEL: Record<Kind, string> = {
  worktree: 'Worktrees',
  'worktree-target': 'Worktree target/ dirs',
  'target-trim': 'incremental/ of recent builds',
  'cargo-cache': 'Cargo caches',
  'project-cache': 'Unity and node caches',
  session: 'Sessions',
  branch: 'Branches',
  'repo-target': 'Main checkout target/ dirs',
  'claude-data': 'Claude data, deleted paths',
};

export interface Strip {
  id: string;
  label: string;
  bytes: number;
  verdict: Verdict;
}

export interface KindStrips {
  kind: Kind;
  label: string;
  count: number;
  bytes: number;
  strips: Strip[];
}

/**
 * Reclaimable bytes by kind: one group per kind that has any, each item a strip as wide as its
 * size, biggest first. Kept items aren't reclaimable, so they aren't drawn.
 */
export function stripsByKind(plan: SweepPlan): KindStrips[] {
  const groups = new Map<Kind, Strip[]>();
  for (const i of plan.items) {
    if (i.verdict === 'keep' || !(i.sizeBytes && i.sizeBytes > 0)) continue;
    const list = groups.get(i.kind) ?? [];
    list.push({ id: i.id, label: i.label, bytes: i.sizeBytes, verdict: i.verdict });
    groups.set(i.kind, list);
  }
  return [...groups]
    .map(([kind, strips]) => {
      strips.sort((a, b) => b.bytes - a.bytes);
      return {
        kind,
        label: KIND_LABEL[kind],
        count: strips.length,
        bytes: strips.reduce((n, s) => n + s.bytes, 0),
        strips,
      };
    })
    .sort((a, b) => b.bytes - a.bytes);
}

/** One repo's branches (#337): the merged ones, by where they are, and what stays. */
export interface BranchGroup {
  repo: string;
  /** Ids of the safe ones, in this machine's clones and on origin. */
  local: string[];
  origin: string[];
  review: number;
  keep: number;
}

/** The repos with a merged branch to delete or one that needs a look, the most first. */
export function branchGroups(plan: SweepPlan): BranchGroup[] {
  const groups = new Map<string, BranchGroup>();
  for (const i of plan.items) {
    if (i.kind !== 'branch') continue;
    const repo = i.repo ?? i.path;
    const g = groups.get(repo) ?? { repo, local: [], origin: [], review: 0, keep: 0 };
    if (i.verdict === 'review') g.review++;
    else if (!tickable(i)) g.keep++;
    else if (i.evidence.where === 'origin') g.origin.push(i.id);
    else g.local.push(i.id);
    groups.set(repo, g);
  }
  const safe = (g: BranchGroup) => g.local.length + g.origin.length;
  return [...groups.values()]
    .filter((g) => safe(g) + g.review > 0)
    .sort((a, b) => safe(b) - safe(a) || a.repo.localeCompare(b.repo));
}

/** A session's bar: working, idle on a closed issue (what Sweep can free), or idle otherwise. */
export type RamState = 'working' | 'closed' | 'idle';

export interface RamBar {
  id: string;
  label: string;
  ramBytes: number;
  state: RamState;
  /** Closed in the Claude app by hand, not by Sweep. */
  manual: boolean;
}

export function ramBars(plan: SweepPlan): RamBar[] {
  return plan.items
    .filter((i) => i.kind === 'session')
    .map((i) => ({
      id: i.id,
      label: i.label,
      ramBytes: i.ramBytes ?? 0,
      state: (i.evidence.status !== 'idle'
        ? 'working'
        : i.verdict === 'safe'
          ? 'closed'
          : 'idle') as RamState,
      manual: i.action.manual,
    }))
    .sort((a, b) => ORDER[a.state] - ORDER[b.state] || b.ramBytes - a.ramBytes);
}
const ORDER: Record<RamState, number> = { working: 0, closed: 1, idle: 2 };

export type ChipTone = 'ok' | 'warn' | 'plain';
export interface EvidenceChip {
  text: string;
  tone: ChipTone;
}

const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);
const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

function ageText(hours: number): string {
  if (hours < 1) return 'written this hour';
  if (hours < 48) return `written ${Math.round(hours)} h ago`;
  return `${Math.round(hours / 24)} days old`;
}

/** What a build folder holds that cargo didn't make (#348), a film or a take: it stays. */
const foreignChips = (e: Record<string, unknown>): EvidenceChip[] => {
  const n = num(e.foreignCount);
  if (!n) return [];
  const bytes = num(e.foreignBytes);
  const size = bytes === null ? '' : `, ${formatBytes(bytes)}`;
  return [{ text: `${many(n, 'file')} cargo didn't make${size}`, tone: 'warn' }];
};

/**
 * The facts behind a verdict as short chips, the ones that decided it first. Lime says the
 * fact is in favour of removing, amber that it holds work, plain that it's only context.
 */
export function chipsFor(item: SweepItem): EvidenceChip[] {
  const e = item.evidence;
  const out: EvidenceChip[] = [];
  const issue = item.issue;
  if (issue)
    out.push({
      text: `#${issue.number} ${issue.closed ? 'closed' : 'open'}`,
      tone: issue.closed ? 'ok' : 'plain',
    });

  if (item.kind === 'worktree') {
    if (e.exists === false) out.push({ text: 'folder gone', tone: 'ok' });
    if (e.locked === true)
      out.push(
        e.lockPidAlive === false
          ? { text: `lock of dead pid ${String(e.lockPid)}`, tone: 'ok' }
          : { text: 'locked', tone: 'plain' },
      );
    const dirty = num(e.dirtyCount);
    if (dirty === null && e.exists !== false) out.push({ text: 'git status unread', tone: 'warn' });
    else if (dirty === 0) out.push({ text: 'clean', tone: 'ok' });
    else if (dirty) out.push({ text: many(dirty, 'uncommitted file'), tone: 'warn' });
    const ignored = num(e.ignoredCount);
    if (ignored) out.push({ text: many(ignored, 'git-ignored item'), tone: 'warn' });
    out.push(...foreignChips(e));
    const unmerged = num(e.unmergedCount);
    if (unmerged === 0) out.push({ text: '0 unmerged', tone: 'ok' });
    else if (unmerged) out.push({ text: many(unmerged, 'unmerged commit'), tone: 'warn' });
    if (typeof e.claim === 'string') out.push({ text: 'claim held', tone: 'plain' });
    else if (e.claimsKnown === false) out.push({ text: 'claims unread', tone: 'warn' });
    const live = Array.isArray(e.liveSessions) ? e.liveSessions.length : 0;
    if (live) out.push({ text: many(live, 'session') + ' in it', tone: 'plain' });
    else if (e.sessionsKnown === false) out.push({ text: 'sessions unread', tone: 'warn' });
    const used = Array.isArray(e.usedBy) ? e.usedBy.length : 0;
    if (used) out.push({ text: many(used, 'process', 'processes') + ' in it', tone: 'plain' });
    if (!issue && e.issueNumber == null) out.push({ text: 'no issue', tone: 'plain' });
  } else if (item.kind === 'worktree-target' || item.kind === 'repo-target') {
    // What decided it first, and then what the checkout it belongs to does.
    if (e.isLink === true) out.push({ text: 'a link', tone: 'plain' });
    const tracked = num(e.trackedCount);
    if (tracked) out.push({ text: many(tracked, 'tracked file'), tone: 'warn' });
    if (e.ignored === false) out.push({ text: 'not git-ignored', tone: 'warn' });
    const foreign = foreignChips(e);
    out.push(...foreign);
    if (e.ignored === true && !tracked && !foreign.length && e.isLink !== true)
      out.push({ text: 'build output', tone: 'ok' });
    // Amber while its age is what holds it: a week, on work that may go on (#350).
    const h = num(e.hoursSinceWrite);
    const young = h !== null && (h < 24 || (item.verdict === 'review' && h < 7 * 24));
    if (h !== null) out.push({ text: ageText(h), tone: young ? 'warn' : 'plain' });
    if (e.locked === true) out.push({ text: 'locked', tone: 'plain' });
    if (typeof e.claim === 'string') out.push({ text: 'claim held', tone: 'plain' });
    else if (e.claimsKnown === false) out.push({ text: 'claims unread', tone: 'warn' });
    const live = Array.isArray(e.liveSessions) ? e.liveSessions.length : 0;
    if (live) out.push({ text: many(live, 'session') + ' in it', tone: 'plain' });
    else if (e.sessionsKnown === false) out.push({ text: 'sessions unread', tone: 'warn' });
    const used = Array.isArray(e.usedBy) ? e.usedBy.length : 0;
    if (used) out.push({ text: many(used, 'process', 'processes') + ' in it', tone: 'plain' });
    const trim = num(e.trimBytes);
    if (trim) out.push({ text: `and ${formatBytes(trim)} of incremental/`, tone: 'plain' });
    out.push({
      text: item.kind === 'repo-target' ? 'main checkout stays' : 'worktree stays',
      tone: 'plain',
    });
  } else if (item.kind === 'target-trim') {
    const h = num(e.hoursSinceWrite);
    if (h !== null) out.push({ text: ageText(h), tone: h < 24 ? 'warn' : 'plain' });
    const folders = Array.isArray(e.folders) ? e.folders.length : 0;
    if (folders > 1) out.push({ text: many(folders, 'profile'), tone: 'plain' });
    out.push({ text: 'dependencies stay built', tone: 'ok' });
  } else if (item.kind === 'cargo-cache') {
    out.push({ text: 'cargo cache', tone: 'ok' });
    out.push(...foreignChips(e));
    const h = num(e.hoursSinceWrite);
    if (h !== null) out.push({ text: ageText(h), tone: h < 24 ? 'warn' : 'plain' });
    const used = Array.isArray(e.usedBy) ? e.usedBy.length : 0;
    if (used) out.push({ text: many(used, 'process', 'processes') + ' using it', tone: 'plain' });
    else out.push({ text: 'rebuildable', tone: 'plain' });
  } else if (item.kind === 'project-cache') {
    if (e.cache === 'unity-library')
      out.push({
        text: `Unity ${typeof e.unityVersion === 'string' ? e.unityVersion : '?'}`,
        tone: 'plain',
      });
    else if (typeof e.lockfile === 'string') out.push({ text: e.lockfile, tone: 'plain' });
    const h = num(e.hoursSinceWrite);
    if (h !== null) out.push({ text: ageText(h), tone: 'plain' });
    if (e.pnpm === true) out.push({ text: 'may free less', tone: 'warn' });
    if (e.editorOpen === true) out.push({ text: 'open in Unity', tone: 'plain' });
    const live = Array.isArray(e.liveSessions) ? e.liveSessions.length : 0;
    if (live) out.push({ text: many(live, 'session') + ' in it', tone: 'plain' });
    else if (e.sessionsKnown === false) out.push({ text: 'sessions unread', tone: 'warn' });
    const used = Array.isArray(e.usedBy) ? e.usedBy.length : 0;
    if (used) out.push({ text: many(used, 'process', 'processes') + ' using it', tone: 'plain' });
  } else if (item.kind === 'session') {
    const status = typeof e.status === 'string' ? e.status : 'unknown';
    const idle = num(e.idleHours);
    out.push({
      text:
        status === 'idle' && idle !== null
          ? `idle ${idle < 1 ? '<1' : Math.round(idle)} h`
          : status,
      tone: status === 'idle' ? 'ok' : 'plain',
    });
    out.push({ text: sessionWhere(e), tone: 'plain' });
    const dirty = num(e.cwdDirtyCount);
    if (dirty) out.push({ text: many(dirty, 'uncommitted file'), tone: 'warn' });
    if (!issue) out.push({ text: 'no #N', tone: 'plain' });
  } else if (item.kind === 'branch') {
    out.push({ text: e.where === 'origin' ? 'on GitHub' : 'this machine', tone: 'plain' });
    const pr = e.mergedPr as { number: number; baseRefName?: string | null } | null | undefined;
    const open = e.openPull as { number: number; role: string } | null | undefined;
    const after = num(e.commitsAfter);
    if (typeof e.checkedOutIn === 'string') out.push({ text: 'checked out', tone: 'plain' });
    if (open) out.push({ text: `${open.role} of open #${open.number}`, tone: 'plain' });
    if (e.pullsKnown === false) out.push({ text: 'GitHub unread', tone: 'warn' });
    if (pr) {
      const elsewhere = pr.baseRefName !== e.defaultBranch;
      out.push({
        text: `#${pr.number} merged${elsewhere ? ` into ${pr.baseRefName ?? '?'}` : ''}`,
        tone: elsewhere ? 'warn' : 'ok',
      });
      if (e.exactHead === true) out.push({ text: 'at its merged head', tone: 'ok' });
      else if (e.inDefault === true) out.push({ text: `in ${e.defaultBranch}`, tone: 'ok' });
      else if (after) out.push({ text: `${many(after, 'commit')} after it`, tone: 'warn' });
    }
  } else if (item.kind === 'claude-data') {
    out.push({ text: 'path gone', tone: item.verdict === 'review' ? 'warn' : 'plain' });
  }
  return out;
}

/** Where a session runs: the Claude app, a terminal, or in the background (`claude --bg`). */
function sessionWhere(e: Record<string, unknown>): string {
  if (e.kind === 'background') return '--bg';
  return e.entrypoint === 'claude-desktop' ? 'desktop' : 'terminal';
}

const VERDICT_ORDER: Record<Verdict, number> = { safe: 0, review: 1, keep: 2 };
const weight = (i: SweepItem) => i.sizeBytes ?? i.ramBytes ?? 0;

/** The rows: safe, then review, then keep; the biggest first in each. */
export function rowsOf(plan: SweepPlan): SweepItem[] {
  return [...plan.items].sort(
    (a, b) => VERDICT_ORDER[a.verdict] - VERDICT_ORDER[b.verdict] || weight(b) - weight(a),
  );
}

export function countsOf(plan: SweepPlan): Record<Verdict, number> {
  const out = { safe: 0, review: 0, keep: 0 };
  for (const i of plan.items) out[i.verdict]++;
  return out;
}
