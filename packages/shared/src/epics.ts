import type { Issue, IssueRef, IssueState } from './model.ts';
import { issueKey } from './model.ts';

// Epics (#134). An epic is a tracking issue: its work lives in its sub-issues, each claimed and
// landed on its own, and the next-issue skill never picks the epic itself. GitHub doesn't close
// a parent when its children close, so once every sub-issue is closed the epic is "ready to
// close out": someone checks its own Done-when end to end (the close-epic skill) before it
// closes. #101 sat at 7/7 while filing from Signal still failed (#127, #129).

/** The label an epic carries. An issue with sub-issues counts as one either way. */
export const EPIC_LABEL = 'epic';

/**
 * Where an epic stands, or null for an issue that isn't one, or is closed.
 *   tracking  some sub-issues are still open (or none are linked yet): agents work those
 *   closeout  every sub-issue is closed and the epic is still open: verify, then close it
 */
export type EpicStage = 'tracking' | 'closeout';

type EpicLike = Pick<Issue, 'state' | 'labels' | 'subIssues'>;

export const isEpic = (i: Pick<Issue, 'labels' | 'subIssues'>): boolean =>
  i.labels.includes(EPIC_LABEL) || (i.subIssues?.total ?? 0) > 0;

export function epicStage(i: EpicLike): EpicStage | null {
  if (i.state !== 'open' || !isEpic(i)) return null;
  const sub = i.subIssues;
  return sub && sub.total > 0 && sub.completed >= sub.total ? 'closeout' : 'tracking';
}

/** "3/7 sub-issues closed", or null when it has none. */
export function subIssueProgress(i: Pick<Issue, 'subIssues'>): string | null {
  const sub = i.subIssues;
  if (!sub || sub.total === 0) return null;
  return `${sub.completed}/${sub.total} sub-issue${sub.total === 1 ? '' : 's'} closed`;
}

/**
 * The most sub-issues GitHub lets one issue have (#298). Linking another to an epic that has
 * them fails, so an agent filing a follow-up there has to file it as a plain issue instead.
 */
export const SUB_ISSUE_CAP = 100;

/** Whether an epic holds as many sub-issues as GitHub allows (#298). */
export const epicFull = (i: Pick<Issue, 'subIssues'>): boolean =>
  (i.subIssues?.total ?? 0) >= SUB_ISSUE_CAP;

/** What an epic's pane says when it's full (#298), beside a count that already reads 100. */
export const EPIC_FULL_TEXT = "full: new follow-ups can't be linked here";

/**
 * Why the sub-issues Signal stored aren't the whole epic (#298), or null when they are. A graph
 * read in part can't be trusted: what it leaves out is work nobody would launch, and a close-out
 * that waits only on what it holds would start while that work is still open.
 */
export function partlyRead(epic: Pick<Issue, 'n' | 'subIssuesUnread'>): string | null {
  const unread = epic.subIssuesUnread ?? 0;
  if (unread <= 0) return null;
  return `Signal couldn't read ${unread} of #${epic.n}'s sub-issues, so it won't run or close out the epic on part of it`;
}

// Dependency graph (#164). Running an epic (#163) launches each sub-issue once what it depends on
// has closed, so it needs one answer: which are ready, and which wait on what. Dependencies have
// two sources, GitHub's blocked-by relations and the `### Depends on` line Request Work writes in
// each body (DESIGN.md §13). They can disagree, so the graph takes their union and says where
// each edge came from; a repo that won't give relations still has its bodies.

/**
 *   ready    open, and nothing it depends on is still open
 *   waiting  open, with `waitingOn` naming what's still open
 *   done     closed
 */
export type EpicNodeState = 'ready' | 'waiting' | 'done';

export interface EpicNode {
  n: number;
  title: string;
  state: EpicNodeState;
  /** The open blockers, as GitHub writes them: `#12`, or `owner/repo#12` for another repo. */
  waitingOn: string[];
  /** Its body answers what it depends on, if only `Nothing.` (#183): see `SubIssueLink`. */
  saysDeps: boolean;
}

/** `from` blocks `to`. `from` is a ref (`#12`); `to` is always one of the epic's sub-issues. */
export interface EpicEdge {
  from: string;
  to: number;
  source: 'github' | 'body' | 'both';
  /** `from` isn't one of the epic's own sub-issues. */
  external: boolean;
}

/** A blocker outside the epic. 'unknown' (never seen) counts as open: better late than early. */
export interface ExternalBlocker {
  ref: string;
  n: number;
  repo?: string;
  state: IssueState | 'unknown';
}

interface EpicGraphParts {
  epic: number;
  /** Blockers before what they block, then by number. */
  nodes: EpicNode[];
  edges: EpicEdge[];
  external: ExternalBlocker[];
}

/** A graph with a cycle is rejected (`ok: false`), but keeps its parts so it can be drawn. */
export type EpicGraph =
  | (EpicGraphParts & { ok: true })
  | (EpicGraphParts & { ok: false; error: string; cycle: number[] });

/**
 * The dependency graph of an epic's sub-issues, from the links the collector stored on it and
 * the issues as the snapshot has them now, so closing a blocker frees what it blocked without
 * waiting for the epic's next read. Pure: it never asks GitHub.
 */
export function epicGraph(
  epic: Pick<Issue, 'projectId' | 'n' | 'subIssueLinks'>,
  issues: Readonly<Record<string, Pick<Issue, 'state'>>>,
): EpicGraph {
  const links = epic.subIssueLinks ?? [];
  const own = new Set(links.map((l) => l.n));
  const here = epic.projectId;
  const known = (repo: string, n: number) => issues[issueKey(repo, n)]?.state;

  const edges: EpicEdge[] = [];
  const external = new Map<string, ExternalBlocker>();
  const blockers = new Map<number, string[]>();
  for (const link of links) {
    const from = new Map<string, EpicEdge>();
    const add = (ref: IssueRef, source: 'github' | 'body') => {
      const repo = ref.repo && ref.repo.toLowerCase() !== here.toLowerCase() ? ref.repo : undefined;
      if (!repo && (ref.n === link.n || ref.n === epic.n)) return;
      const key = repo ? `${repo}#${ref.n}` : `#${ref.n}`;
      const seen = from.get(key);
      if (seen) {
        if (seen.source !== source) seen.source = 'both';
        return;
      }
      const isOwn = !repo && own.has(ref.n);
      from.set(key, { from: key, to: link.n, source, external: !isOwn });
      if (!isOwn && !external.has(key))
        external.set(key, {
          ref: key,
          n: ref.n,
          ...(repo ? { repo } : {}),
          state: known(repo ?? here, ref.n) ?? (source === 'github' ? ref.state : 'unknown'),
        });
    };
    for (const ref of link.blockedBy ?? []) add(ref, 'github');
    for (const n of link.dependsOn) add({ n, state: 'open' }, 'body');
    edges.push(...from.values());
    blockers.set(link.n, [...from.keys()]);
  }

  const stateOf = new Map(links.map((l) => [l.n, known(here, l.n) ?? l.state]));
  const isOpen = (ref: string): boolean => {
    const ext = external.get(ref);
    return ext ? ext.state !== 'closed' : stateOf.get(Number(ref.slice(1))) === 'open';
  };
  const byN = new Map(links.map((l) => [l.n, l]));
  const node = (n: number): EpicNode => {
    const { title, saysDeps = false } = byN.get(n)!;
    if (stateOf.get(n) === 'closed') return { n, title, state: 'done', waitingOn: [], saysDeps };
    const waitingOn = blockers.get(n)!.filter(isOpen);
    return { n, title, state: waitingOn.length ? 'waiting' : 'ready', waitingOn, saysDeps };
  };

  // Kahn's order over the epic's own edges: whatever it can't place depends on a cycle.
  const inner = edges
    .filter((e) => !e.external)
    .map((e): [number, number] => [Number(e.from.slice(1)), e.to]);
  const all = [...own].sort((a, b) => a - b);
  const order = topoOrder(all, inner);
  const parts = { epic: epic.n, edges, external: [...external.values()] };
  if (order.length === all.length) return { ok: true, ...parts, nodes: order.map(node) };

  const placed = new Set(order);
  const cycle = findCycle(
    all.filter((n) => !placed.has(n)),
    inner,
  );
  return {
    ok: false,
    ...parts,
    nodes: [...order, ...all.filter((n) => !placed.has(n))].map(node),
    cycle,
    error: `Dependency cycle: ${[...cycle, cycle[0]].map((n) => `#${n}`).join(' → ')}`,
  };
}

/** The nodes, each after everything that blocks it, ties by number. */
function topoOrder(nodes: number[], edges: [number, number][]): number[] {
  const into = new Map(nodes.map((n) => [n, 0]));
  for (const [, to] of edges) into.set(to, into.get(to)! + 1);
  const order: number[] = [];
  const free = nodes.filter((n) => into.get(n) === 0);
  while (free.length) {
    const n = free.shift()!;
    order.push(n);
    for (const [from, to] of edges) {
      if (from !== n) continue;
      into.set(to, into.get(to)! - 1);
      if (into.get(to) === 0) free.push(to);
    }
    free.sort((a, b) => a - b);
  }
  return order;
}

/**
 * The cycle that holds sub-issue `n` (#288): one it's in, or one somewhere behind it, among the
 * sub-issues still open, lowest first as `cycle` reads. Without `n`, any open cycle: what holds
 * the close-out. Null when nothing open goes round, which is always so for an `ok` graph.
 *
 * Only open sub-issues count. A closed one waits on nothing, so a cycle through it has already
 * been broken, and what's behind it is free to start. The graph still says `ok: false` for it,
 * since its edges stand, but it holds nothing.
 */
export function cycleHolding(
  graph: Pick<EpicGraph, 'nodes' | 'edges'>,
  n?: number,
): number[] | null {
  const open = new Set(graph.nodes.filter((x) => x.state !== 'done').map((x) => x.n));
  const inner = graph.edges
    .filter((e) => !e.external)
    .map((e): [number, number] => [Number(e.from.slice(1)), e.to])
    .filter(([from, to]) => open.has(from) && open.has(to));
  const all = [...open].sort((a, b) => a - b);
  const placed = new Set(topoOrder(all, inner));
  const stuck = all.filter((x) => !placed.has(x));
  if (n === undefined) return stuck.length ? findCycle(stuck, inner) : null;
  // Kahn leaves behind every node in a cycle and every node behind one, and nothing else.
  return stuck.includes(n) ? findCycle(stuck, inner, n) : null;
}

/**
 * "#313 ↔ #317 depend on each other", or "#3 → #5 → #7 → #3 depend on each other" for a longer
 * one: what a cycle that holds an epic run is called, wherever it's named (#288).
 */
export function cycleText(cycle: readonly number[]): string {
  const refs = cycle.map((n) => `#${n}`);
  const round = refs.length === 2 ? refs.join(' ↔ ') : [...refs, refs[0]].join(' → ');
  return `${round} depend on each other`;
}

/**
 * One cycle among the nodes Kahn's order couldn't place, starting at its lowest: [3, 5] reads
 * #3 → #5 → #3. Each of those still has a blocker among them, so walking from blocked to
 * blocker never runs out, and the first node it meets twice closes a cycle. Never loops forever.
 * Walking from `start`, the cycle found is the one behind `start` (or through it).
 */
function findCycle(stuck: number[], edges: [number, number][], start = stuck[0]!): number[] {
  const left = new Set(stuck);
  const blockerOf = (n: number) =>
    edges
      .filter(([from, to]) => to === n && left.has(from))
      .map(([from]) => from)
      .sort((a, b) => a - b)[0]!;
  const path: number[] = [];
  let at = start;
  while (!path.includes(at)) {
    path.push(at);
    at = blockerOf(at);
  }
  const cycle = path.slice(path.indexOf(at)).reverse();
  const low = cycle.indexOf(Math.min(...cycle));
  return [...cycle.slice(low), ...cycle.slice(0, low)];
}

const ISSUE_REF = /(?<![\w/#])#(\d+)\b/g;
const DEPENDS_SECTION =
  /^#{2,4}[ \t]*Depends on[ \t]*\r?$([\s\S]*?)(?=^#{1,6}\s|^---[ \t]*\r?$|$(?![\s\S]))/im;
const DEPENDS_LINE = /^[ \t]*(?:[-*][ \t]*)?\**Depends on\**:?\**[ \t]+(.*)$/gim;
const NOTHING = /^[\s*_>-]*(?:nothing|none)\b/i;
/** The relations a body names beside its dependencies, where its dependencies end (#289). */
const OTHER_RELATION = /\b(?:Part of|Blocks|May duplicate|Relates to|Related to|See also)\b/i;

/**
 * What a body says it depends on (DESIGN.md §13): its `### Depends on` section, or, in a body
 * written by hand, its `Depends on …` lines, each cut before `Part of`, `Blocks`,
 * `May duplicate`, `Relates to`, `Related to` or `See also`, which name other relations.
 * Request Work writes those under `### Related` now (#289); bodies filed before it, and by
 * hand, still put them here.
 */
function dependsOnText(body: string): string[] {
  const section = DEPENDS_SECTION.exec(body);
  const lines = section ? [section[1]!] : [...body.matchAll(DEPENDS_LINE)].map((m) => m[1]!);
  return lines.map((line) => line.split(OTHER_RELATION)[0]!);
}

/**
 * The issues a body says it depends on (DESIGN.md §13): the `#n`s of its `### Depends on`
 * section, or of a line of its own like `Depends on #12, #14.` `Nothing.` and a ticket named by
 * its title (filed before it had a number) give none.
 */
export function dependsOnIssues(body: string): number[] {
  const found = new Set<number>();
  for (const said of dependsOnText(body))
    for (const m of said.matchAll(ISSUE_REF)) found.add(Number(m[1]));
  return [...found];
}

/**
 * Whether a body answers what it depends on (#183): it names issues, or says `Nothing.` as
 * Request Work writes for a ticket that may start first. A body with no such section, or one
 * naming only a title or another repo's issue, says nothing Signal can read.
 */
export function saysDependsOn(body: string): boolean {
  return dependsOnIssues(body).length > 0 || dependsOnText(body).some((t) => NOTHING.test(t));
}
