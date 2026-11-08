import { create } from 'zustand';
import {
  epicHold,
  isEpic,
  isRunLive,
  partlyRead,
  runsHere,
  sessionGroups,
  sessionName,
  type EpicEdge,
  type EpicGraph,
  type ExternalBlocker,
  type Issue,
  type Slots,
  type LaunchBody,
  type LaunchMode,
  type LaunchModel,
  type LaunchOutcome,
  type Run,
  type RunTarget,
  type Snapshot,
} from '@signal/shared';

// The launch form's pure half (#22): what it would start, and how far each start has got.

/** What the form remembers between opens, for the life of the page. */
interface LaunchPrefs {
  model: LaunchModel;
  mode: LaunchMode;
  target: RunTarget;
  present: boolean;
  set(change: Partial<Omit<LaunchPrefs, 'set'>>): void;
}

export const useLaunchPrefs = create<LaunchPrefs>()((set) => ({
  model: 'opus',
  mode: 'auto',
  target: 'worktree',
  present: true,
  set: (change) => set(change),
}));

export interface PreviewSession {
  key: string;
  name: string;
  issues: number[];
}

/** The sessions the form would start, named as signald will name them. */
export function previewSessions(
  state: Pick<Snapshot, 'issues'>,
  projectId: string,
  issues: readonly number[],
  perIssue: boolean,
  skillName: string | null,
): PreviewSession[] {
  const titles = new Map<number, string>();
  for (const i of Object.values(state.issues))
    if (i.projectId === projectId) titles.set(i.n, i.title);
  return sessionGroups(issues, perIssue).map((group) => ({
    key: group.join('-') || 'one',
    name: sessionName(group, titles, skillName),
    issues: group,
  }));
}

/** `5`, `#5`, `5, 7 #9` → issue numbers, in order, without repeats. */
export function parseIssueList(text: string): number[] {
  const ns = [...text.matchAll(/\d+/g)].map((m) => Number(m[0])).filter((n) => n > 0);
  return [...new Set(ns)];
}

/** Why the form can't launch yet, or null when it can. */
export function launchBlocker(
  body: Pick<LaunchBody, 'projectId' | 'issues' | 'skillId' | 'brief'>,
): string | null {
  if (!body.projectId) return 'pick a project';
  if (body.issues.length === 0 && !body.skillId && !body.brief.trim())
    return 'pick an issue or a skill, or write a brief';
  return null;
}

/** One launched session's progress, read live from the state. */
export type Stage =
  | { stage: 'refused'; error: string }
  /** Waiting for a slot (#132): nothing spawned yet. `position` 1 starts next, of `of`. */
  | { stage: 'queued'; position: number; of: number }
  /**
   * An epic's sub-issue (or its close-out) waiting on a merge (#165, #166): `waitingOn` as refs,
   * `#12` or `owner/repo#12`. `paused`: every sub-issue that holds it, by issue number (#202),
   * empty when none does: a run that failed or was stopped, or one in `merged`.
   */
  | {
      stage: 'blocked';
      waitingOn: string[];
      closeOut: boolean;
      paused: number[];
      /** #199: those of `paused` whose PR merged into `into`, not the default branch. */
      merged: { n: number; into: string }[];
      /** #288: the dependency cycle it's in or behind, lowest first; null when none holds it. */
      stalled: number[] | null;
    }
  /** Paused by Chris to free its slot (#153): its session is stopped until a resume. */
  | { stage: 'paused' }
  /** claude said yes; `claude agents` hasn't listed the session yet. */
  | { stage: 'starting' }
  /** The run knows its session id; the sessions collector hasn't seen it yet. */
  | { stage: 'linked'; sessionId: string }
  /** It's on the Board. `ms` is from pressing Launch. */
  | { stage: 'board'; sessionId: string; ms: number | null }
  /** A cloud session: nothing local to watch, only its link (#21 §6). */
  | { stage: 'cloud'; url: string | null }
  | { stage: 'ended'; status: Run['status'] };

export function stageOf(
  outcome: LaunchOutcome,
  run: Run | undefined,
  state: Pick<Snapshot, 'sessions'>,
  seenAt: Map<string, number>,
  launchedAt: number,
  /** Its place in the queue now (`placeIn`), null once it has left it. */
  place: { position: number; of: number } | null = null,
): Stage {
  if (!outcome.ok) return { stage: 'refused', error: outcome.error ?? 'refused' };
  if (place) return { stage: 'queued', ...place };
  const r = run ?? outcome.run;
  const hold = epicHold(r);
  if (hold)
    return {
      stage: 'blocked',
      waitingOn: [...hold.blockedBy.map((n) => `#${n}`), ...(hold.elsewhere ?? [])],
      closeOut: !!hold.closeOut,
      paused: (hold.paused ?? []).map((p) => p.by).sort((a, b) => a - b),
      merged: (hold.paused ?? [])
        .flatMap((p) => (p.status === 'merged' ? [{ n: p.by, into: p.base }] : []))
        .sort((a, b) => a.n - b.n),
      stalled: hold.stalled?.length ? hold.stalled : null,
    };
  if (r.status === 'paused') return { stage: 'paused' };
  if (r.target === 'cloud') return { stage: 'cloud', url: r.url };
  if (!r.sessionId)
    return isRunLive(r) ? { stage: 'starting' } : { stage: 'ended', status: r.status };
  if (state.sessions[r.sessionId]) {
    const at = seenAt.get(r.sessionId);
    return { stage: 'board', sessionId: r.sessionId, ms: at ? at - launchedAt : null };
  }
  if (!isRunLive(r)) return { stage: 'ended', status: r.status };
  return { stage: 'linked', sessionId: r.sessionId };
}

/**
 * The line beside Launch (#133): "3 of 5 slots used", and whether this launch will wait. Null
 * when there's no budget, so the form says nothing about slots. Cloud and laptop sessions run
 * elsewhere and never take a slot here.
 */
export function slotsLine(
  slots: Pick<Slots, 'budget' | 'used' | 'queue'>,
  target: RunTarget,
  sessions: number,
): string | null {
  if (slots.budget === null) return null;
  const used = `${slots.used} of ${slots.budget} slots used`;
  if (!runsHere(target)) return `${used} · ${target} takes none`;
  const free = Math.max(slots.budget - slots.used, 0);
  const waiting = slots.queue.length;
  // A new launch never jumps the queue: with anything waiting, all of these wait too.
  const queues = waiting > 0 ? sessions : Math.max(sessions - free, 0);
  if (queues === 0) return used;
  const these =
    queues < sessions
      ? `${queues} of ${sessions} will queue`
      : sessions === 1
        ? 'this one will queue'
        : `all ${sessions} will queue`;
  return [used, waiting > 0 && `${waiting} waiting`, these].filter(Boolean).join(' · ');
}

/**
 * What to type when claude refuses a folder it doesn't trust (#21): Signal never gets round
 * trust, so the hint is to open claude there once.
 */
export const trustHint = (error: string): boolean => /not trusted/i.test(error);

// --- Running an epic (#166) -------------------------------------------------------------------
//
// `Run this epic…` opens the form on an epic. Before anything starts it draws the sub-issues as
// `epicGraph` (#164) has them: blockers to the left of what they block, ready ones solid, waiting
// ones dashed with what they wait on. A wrong `Depends on` line launches work too early, so the
// graph is the last look before Start; a sub-issue with no line and no relation says so rather
// than passing as ready.

/** An epic Issue focus offers to run: open, and with sub-issues still open. */
export const runnableEpic = (i: Pick<Issue, 'state' | 'labels' | 'subIssues'>): boolean =>
  i.state === 'open' && isEpic(i) && (i.subIssues?.total ?? 0) > (i.subIssues?.completed ?? 0);

/** A node's box, in px: the layout is fixed-size so the edges are drawn without measuring. */
export const NODE_W = 196;
export const NODE_H = 56;
const GAP_X = 52;
const GAP_Y = 12;

/**
 *   ready     starts now (through the queue)
 *   running   a live run has it already: the epic run leaves it alone
 *   waiting   blocked until what it waits on merges
 *   done      closed
 */
export type EpicLook = 'ready' | 'running' | 'waiting' | 'done';

export interface LaidNode {
  n: number;
  title: string;
  look: EpicLook;
  /** One line under the title: `waits on #12`, `depends on nothing`, `no dependencies found`. */
  caption: string;
  /**
   * No edge into it at all, from GitHub or a body, and no body saying `Nothing.` either (#183):
   * nothing says it may start first.
   */
  noDeps: boolean;
  col: number;
  row: number;
  x: number;
  y: number;
}

export interface LaidEdge {
  from: number;
  to: number;
  /** An SVG path, from the blocker's right side to the blocked one's left. */
  d: string;
  source: EpicEdge['source'];
  /** The blocker is still open, so the edge still holds. */
  holds: boolean;
}

export interface EpicLayout {
  width: number;
  height: number;
  nodes: LaidNode[];
  edges: LaidEdge[];
  /** Blockers outside the epic, said under the graph rather than drawn as nodes. */
  external: ExternalBlocker[];
}

/**
 * An epic's graph in columns: a node's column is the longest chain of blockers before it, so all
 * it waits on sits to its left. Within a column, `epicGraph`'s order (blockers first, then by
 * number), shorter columns centred. `running`: sub-issues a live run has already.
 */
export function layoutEpic(graph: EpicGraph, running: ReadonlySet<number> = new Set()): EpicLayout {
  const inner = graph.edges
    .filter((e) => !e.external)
    .map((e) => ({ ...e, fromN: Number(e.from.slice(1)) }));
  // epicGraph puts blockers first, so one pass settles every column. A cycle's nodes come last
  // and unordered; they land wherever they fall, and Start is refused anyway.
  const col = new Map<number, number>();
  for (const node of graph.nodes) {
    const before = inner.filter((e) => e.to === node.n).map((e) => col.get(e.fromN) ?? -1);
    col.set(node.n, Math.max(-1, ...before) + 1);
  }
  const columns: number[][] = [];
  for (const node of graph.nodes) (columns[col.get(node.n)!] ??= []).push(node.n);
  const rows = Math.max(1, ...columns.map((c) => c.length));
  const into = new Set(graph.edges.map((e) => e.to));

  const nodes: LaidNode[] = graph.nodes.map((node) => {
    const c = col.get(node.n)!;
    const column = columns[c]!;
    const row = column.indexOf(node.n);
    const look: EpicLook =
      node.state === 'done'
        ? 'done'
        : running.has(node.n)
          ? 'running'
          : node.state === 'waiting'
            ? 'waiting'
            : 'ready';
    const why: ReadyWhy = into.has(node.n) ? 'blockers' : node.saysDeps ? 'nothing' : 'unsaid';
    return {
      n: node.n,
      title: node.title,
      look,
      caption: caption(look, node.waitingOn, why),
      noDeps: why === 'unsaid',
      col: c,
      row,
      x: c * (NODE_W + GAP_X),
      y: ((rows - column.length) * (NODE_H + GAP_Y)) / 2 + row * (NODE_H + GAP_Y),
    };
  });
  const at = new Map(nodes.map((n) => [n.n, n]));
  const edges: LaidEdge[] = inner.map((e) => {
    const a = at.get(e.fromN)!;
    const b = at.get(e.to)!;
    const [x1, y1, x2, y2] = [a.x + NODE_W, a.y + NODE_H / 2, b.x, b.y + NODE_H / 2];
    const bend = Math.max((x2 - x1) / 2, 24);
    return {
      from: e.fromN,
      to: e.to,
      d: `M${x1} ${y1} C${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`,
      source: e.source,
      holds: a.look !== 'done',
    };
  });
  const cols = Math.max(columns.length, 1);
  return {
    width: cols * NODE_W + (cols - 1) * GAP_X,
    height: rows * NODE_H + (rows - 1) * GAP_Y,
    nodes,
    edges,
    external: graph.external,
  };
}

/**
 * Why a sub-issue with nothing open before it may start:
 *   blockers  it had some, and they've closed
 *   nothing   its body says it depends on nothing (Request Work's `Nothing.`)
 *   unsaid    no relation and no body says anything either way
 */
type ReadyWhy = 'blockers' | 'nothing' | 'unsaid';

function caption(look: EpicLook, waitingOn: readonly string[], why: ReadyWhy): string {
  switch (look) {
    case 'done':
      return 'closed';
    case 'running':
      return 'already running · left to it';
    case 'waiting':
      return `waits on ${waitingOn.join(', ')}`;
    case 'ready':
      // Solid and lit already says ready; the caption says why, or that nothing said.
      return why === 'blockers'
        ? 'ready · blockers closed'
        : why === 'nothing'
          ? 'ready · depends on nothing'
          : 'no dependencies found';
  }
}

/**
 * Arrow keys through the graph, which is one Tab stop. Right and left follow the edges, to what
 * this one blocks or waits on, else to the nearest node in the next column; up and down move
 * within a column; Home and End go to the first and the last. Null: not a move.
 */
export function stepFocus(layout: EpicLayout, from: number, key: string): number | null {
  const nodes = layout.nodes;
  const here = nodes.find((n) => n.n === from);
  if (!here) return nodes[0]?.n ?? null;
  const toward = (col: number, linked: number[]) => {
    const column = nodes.filter((n) => n.col === col);
    const pool = column.some((n) => linked.includes(n.n))
      ? column.filter((n) => linked.includes(n.n))
      : column;
    const dy = (n: LaidNode) => Math.abs(n.y - here.y);
    return pool.sort((a, b) => dy(a) - dy(b) || a.n - b.n)[0]?.n ?? null;
  };
  switch (key) {
    case 'ArrowRight':
      return toward(
        here.col + 1,
        layout.edges.filter((e) => e.from === from).map((e) => e.to),
      );
    case 'ArrowLeft':
      return toward(
        here.col - 1,
        layout.edges.filter((e) => e.to === from).map((e) => e.from),
      );
    case 'ArrowDown':
    case 'ArrowUp': {
      const column = nodes.filter((n) => n.col === here.col);
      return column[here.row + (key === 'ArrowDown' ? 1 : -1)]?.n ?? null;
    }
    case 'Home':
      return nodes[0]?.n ?? null;
    case 'End':
      return nodes.at(-1)?.n ?? null;
    default:
      return null;
  }
}

/** Why Start can't run this epic yet, or null when it can. */
export function epicBlocker(
  epic: Pick<Issue, 'n' | 'subIssueLinks' | 'subIssuesUnread'> | undefined,
  graph: EpicGraph | null,
  running: ReadonlySet<number>,
): string | null {
  if (!epic) return 'Signal hasn’t read this issue yet';
  if (!graph || !epic.subIssueLinks?.length)
    return 'Signal hasn’t read its sub-issues yet; they come with the next GitHub poll';
  const unread = partlyRead(epic);
  if (unread) return unread;
  if (!graph.ok) return `${graph.error}: fix a Depends on line or a relation on GitHub`;
  if (!graph.nodes.some((n) => n.state !== 'done' && !running.has(n.n)))
    return 'every open sub-issue already has a run';
  return null;
}

/**
 * What Start does, said beside the graph: what starts now, what waits, and the close-out, as
 * `closeOutText` names it (`/close-epic 12`, or `a close-out of #12` with no skill for it).
 */
export function epicPlanText(layout: EpicLayout, closeOut: string): string {
  const count = (look: EpicLook) => layout.nodes.filter((n) => n.look === look).length;
  const [ready, waiting, running] = [count('ready'), count('waiting'), count('running')];
  return [
    ready === 0
      ? 'nothing starts now'
      : `${ready === 1 ? `#${layout.nodes.find((n) => n.look === 'ready')!.n} starts` : `${ready} start`} now, through the queue`,
    waiting > 0 && `${waiting} as ${waiting === 1 ? 'its blockers merge' : 'their blockers merge'}`,
    running > 0 && `${running} already running, left alone`,
    `${closeOut} last`,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Sub-issues of `projectId` that a live run already has: the epic run leaves those alone. */
export function runningIssues(runs: Readonly<Record<string, Run>>, projectId: string): Set<number> {
  const out = new Set<number>();
  for (const r of Object.values(runs))
    if (r.kind === 'agent' && r.projectId === projectId && r.issueN !== null && isRunLive(r))
      out.add(r.issueN);
  return out;
}
