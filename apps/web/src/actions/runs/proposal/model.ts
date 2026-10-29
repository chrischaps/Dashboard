import {
  LEVELS,
  checkProposal,
  proposalBasis,
  type BodyOfWork,
  type FiledIssue,
  type Level,
  type ProposedTicket,
  type RequestFiling,
  type RequestProposal,
  type Run,
} from '@signal/shared';

// The proposal panel's model (#108): what Chris has checked and changed, as plain data, and what
// that makes of the proposal filing (#106) is sent. Nothing here touches the store or the DOM.

/** The proposal as Chris is shaping it: the edited copy, and the keys he means to file. */
export interface Draft {
  proposal: RequestProposal;
  checked: ReadonlySet<string>;
}

/** Every ticket checked except a likely duplicate, which waits to be looked at. */
export function startDraft(p: RequestProposal): Draft {
  return {
    proposal: p,
    checked: new Set(p.tickets.filter((t) => !t.duplicateOf).map((t) => t.key)),
  };
}

/** Likely duplicates first, so they're judged before anything else; otherwise as proposed. */
export function ordered(p: RequestProposal): ProposedTicket[] {
  return [...p.tickets.filter((t) => t.duplicateOf), ...p.tickets.filter((t) => !t.duplicateOf)];
}

/**
 * What filing gets: the checked tickets only. A checked ticket that waited on an unchecked one
 * no longer does, since that ticket won't exist; `droppedDeps` says which, so the panel can.
 */
export function toFile(d: Draft): RequestProposal {
  const keep = d.proposal.tickets.filter((t) => d.checked.has(t.key));
  const keys = new Set(keep.map((t) => t.key));
  return {
    ...d.proposal,
    tickets: keep.map((t) => ({
      ...t,
      dependsOn: t.dependsOn.filter((r) => r.startsWith('#') || keys.has(r)),
    })),
  };
}

/** The local dependencies unchecking let go of: `b` no longer waits on `a`. */
export function droppedDeps(d: Draft): { key: string; dep: string }[] {
  return d.proposal.tickets
    .filter((t) => d.checked.has(t.key))
    .flatMap((t) =>
      t.dependsOn
        .filter((r) => !r.startsWith('#') && !d.checked.has(r))
        .map((dep) => ({ key: t.key, dep })),
    );
}

/** `checkProposal` on what would be filed, plus the one thing it can't say: nothing checked. */
export function problemsOf(d: Draft): string[] {
  const p = toFile(d);
  if (p.tickets.length === 0) return ['nothing is checked'];
  const out = checkProposal(p);
  p.tickets.forEach((t, i) => {
    if (!t.title.trim()) out.push(`tickets[${i}].title: ${t.key} has no title`);
  });
  return out;
}

// --- Edits ----------------------------------------------------------------------------------

export type TicketPatch = Partial<
  Pick<ProposedTicket, 'title' | 'why' | 'scope' | 'doneWhen' | 'impact' | 'complexity'>
>;

const mapTicket = (
  p: RequestProposal,
  key: string,
  f: (t: ProposedTicket) => ProposedTicket,
): RequestProposal => ({ ...p, tickets: p.tickets.map((t) => (t.key === key ? f(t) : t)) });

export const editTicket = (p: RequestProposal, key: string, patch: TicketPatch) =>
  mapTicket(p, key, (t) => ({ ...t, ...patch }));

export const removeDep = (p: RequestProposal, key: string, dep: string) =>
  mapTicket(p, key, (t) => ({ ...t, dependsOn: t.dependsOn.filter((d) => d !== dep) }));

const rank = (l: Level) => LEVELS.indexOf(l);
const union = <T>(a: T[], b: T[]) => [...new Set([...a, ...b])];

/**
 * `from` folded into `into`: one ticket that does both. Its title is `into`'s; the why, scope,
 * done-when, labels, risks and images are both; impact and complexity are the higher of the two
 * (with that one's reason). It waits on what either waited on, and whatever waited on `from`
 * now waits on `into`. Merging two tickets is "this is one ticket, not two".
 */
export function mergeTickets(p: RequestProposal, into: string, from: string): RequestProposal {
  const a = p.tickets.find((t) => t.key === into);
  const b = p.tickets.find((t) => t.key === from);
  if (!a || !b || a === b) return p;
  const higher = (x: ProposedTicket['impact'], y: ProposedTicket['impact']) =>
    rank(y.level) > rank(x.level) ? y : x;
  const merged: ProposedTicket = {
    ...a,
    kind: a.kind === b.kind ? a.kind : a.kind === 'bug' || b.kind === 'bug' ? 'bug' : 'feature',
    why: `${a.why.trim()}\n\n${b.why.trim()}`,
    scope: union(a.scope, b.scope),
    doneWhen: union(a.doneWhen, b.doneWhen),
    impact: higher(a.impact, b.impact),
    complexity: higher(a.complexity, b.complexity),
    labels: union(a.labels, b.labels),
    dependsOn: union(a.dependsOn, b.dependsOn).filter((d) => d !== into && d !== from),
    risks: [...a.risks, ...b.risks.filter((r) => !a.risks.some((o) => o.risk === r.risk))],
    images: union(a.images, b.images),
    duplicateOf: a.duplicateOf ?? b.duplicateOf,
  };
  return {
    ...p,
    tickets: p.tickets
      .filter((t) => t.key !== from)
      .map((t) =>
        t.key === into
          ? merged
          : {
              ...t,
              dependsOn: [...new Set(t.dependsOn.map((d) => (d === from ? into : d)))].filter(
                (d) => d !== t.key,
              ),
            },
      ),
  };
}

/** The draft after a merge: `from` is gone, and `into` is checked if either was. */
export function mergeDraft(d: Draft, into: string, from: string): Draft {
  const checked = new Set(d.checked);
  const either = checked.has(into) || checked.has(from);
  checked.delete(from);
  if (either) checked.add(into);
  return { proposal: mergeTickets(d.proposal, into, from), checked };
}

/** Lines in a textarea, one item each; blank lines dropped. */
export const linesOf = (text: string): string[] =>
  text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

// --- Saying it --------------------------------------------------------------------------------

/** "joins m7-review", "new epic: Multiplayer trade", or "standalone". */
export function bodyOfWorkLine(b: BodyOfWork): string {
  if (b === 'none') return 'standalone';
  if ('existing' in b) return `joins ${b.existing}`;
  return `new epic: ${b.new.title}`;
}

/** "File 3 issues", "File epic + 3", "File 1 issue". */
export function fileLabel(p: RequestProposal): string {
  const n = p.tickets.length;
  const b = p.bodyOfWork;
  if (typeof b === 'object' && 'new' in b) return `File epic + ${n}`;
  return `File ${n} ${n === 1 ? 'issue' : 'issues'}`;
}

/** The most likely of a ticket's risks, for the card's one-line count. */
export function topLikelihood(t: Pick<ProposedTicket, 'risks'>): Level | null {
  let top: Level | null = null;
  for (const r of t.risks) if (top === null || rank(r.likelihood) > rank(top)) top = r.likelihood;
  return top;
}

// --- The hash ---------------------------------------------------------------------------------

/** `sha256:` over `proposalBasis`, as signald and file.mjs take it, with `crypto.subtle`. */
export async function hashProposal(p: RequestProposal): Promise<string> {
  const bytes = new TextEncoder().encode(proposalBasis(p));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `sha256:${hex}`;
}

// --- The graph --------------------------------------------------------------------------------

export interface GraphNode {
  /** A local key (`a`) or an existing issue (`#98`). */
  id: string;
  existing: boolean;
  /** Column: 0 for what waits on nothing here, then one past the furthest dependency. */
  col: number;
  /** Row within the column. */
  row: number;
  checked: boolean;
  duplicate: boolean;
}

export interface Graph {
  nodes: GraphNode[];
  /** `from` must land before `to`. */
  edges: { from: string; to: string; dropped: boolean }[];
  cols: number;
  rows: number;
}

/**
 * The order of work, left to right: existing issues the tickets wait on (hollow), then each
 * ticket one column past the furthest thing it waits on. Unchecked tickets stay in the picture,
 * faint, so unchecking doesn't rearrange what Chris is looking at. Null with one ticket and no
 * existing dependency: there's no order to show.
 */
export function graphOf(d: Draft): Graph | null {
  const { tickets } = d.proposal;
  const keys = new Set(tickets.map((t) => t.key));
  const existing = [
    ...new Set(tickets.flatMap((t) => t.dependsOn.filter((r) => r.startsWith('#')))),
  ];
  if (tickets.length < 2 && existing.length === 0) return null;

  const byKey = new Map(tickets.map((t) => [t.key, t]));
  const col = new Map<string, number>(existing.map((e) => [e, 0]));
  const base = existing.length ? 1 : 0;
  const colOf = (k: string, seen: Set<string>): number => {
    if (col.has(k)) return col.get(k)!;
    if (seen.has(k)) return base; // a cycle; checkProposal names it
    seen.add(k);
    const deps = byKey
      .get(k)!
      .dependsOn.filter((r) => r !== k && (keys.has(r) || r.startsWith('#')));
    const c = deps.length ? Math.max(...deps.map((r) => colOf(r, seen) + 1)) : base;
    col.set(k, c);
    return c;
  };
  for (const t of tickets) colOf(t.key, new Set());

  const rowsIn = new Map<number, number>();
  const place = (id: string) => {
    const c = col.get(id)!;
    const row = rowsIn.get(c) ?? 0;
    rowsIn.set(c, row + 1);
    return { col: c, row };
  };
  const nodes: GraphNode[] = [
    ...existing.map((id) => ({
      id,
      existing: true,
      checked: true,
      duplicate: false,
      ...place(id),
    })),
    ...ordered(d.proposal).map((t) => ({
      id: t.key,
      existing: false,
      checked: d.checked.has(t.key),
      duplicate: !!t.duplicateOf,
      ...place(t.key),
    })),
  ];
  const edges = tickets.flatMap((t) =>
    t.dependsOn
      .filter((r) => r !== t.key && (keys.has(r) || r.startsWith('#')))
      .map((r) => ({
        from: r,
        to: t.key,
        dropped: !d.checked.has(t.key) || (!r.startsWith('#') && !d.checked.has(r)),
      })),
  );
  return {
    nodes,
    edges,
    cols: Math.max(...nodes.map((n) => n.col)) + 1,
    rows: Math.max(...rowsIn.values()),
  };
}

// --- Filing and asking again, as runs -----------------------------------------------------------

/**
 * The filing runs (#106) of one proposal, by the hash in their args, newest first. The run
 * names Signal's project id, which is lowercase; the proposal spells the repo as `gh` does.
 */
export function filingsOf(runs: Record<string, Run>, project: string, hash: string): Run[] {
  return Object.values(runs)
    .filter(
      (r) =>
        r.kind === 'action' &&
        r.args[0] === 'request-work' &&
        r.args[1] === 'file' &&
        r.args[2]?.toLowerCase() === project.toLowerCase() &&
        r.args[3] === hash,
    )
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

const isFiling = (v: unknown): v is RequestFiling =>
  !!v && typeof v === 'object' && Array.isArray((v as RequestFiling).tickets);

/** What a filing run has filed so far (its result is updated as it goes). */
export function filedOf(run: Run | null | undefined): RequestFiling | null {
  return run && isFiling(run.result) ? run.result : null;
}

/** The issue a ticket became, by its key. */
export function filedByKey(f: RequestFiling | null): Map<string, FiledIssue> {
  return new Map((f?.tickets ?? []).map((t) => [t.key, t]));
}

/**
 * The upload ids a run's request came with (`<sha256>.png`), read back from its prompt line,
 * where signald wrote them as absolute paths under `uploads/`. Asking again sends the same.
 */
export function uploadIdsOf(run: Pick<Run, 'args'>): string[] {
  const found = run.args.join(' ').matchAll(/uploads[\\/]+([0-9a-f]{64}\.(?:png|jpg|gif|webp))/g);
  return [...new Set([...found].map((m) => m[1]!))];
}

/** The longest note "Ask again" takes, as SKILL.md's `note` input says. */
export const NOTE_MAX = 2000;
