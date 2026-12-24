// --- Request Work: the ticket shape (#103, DESIGN.md §13) -----------------------------------
//
// Every piece of Request Work (#101) speaks one language: a `RequestProposal`. The skill (#105)
// writes one, the panel (#108) draws and edits it, and filing (#106) turns it into issues with
// `ticketLabels` and `ticketBody`. The JSON Schema is skills/request-work/result.schema.json;
// `checkProposal` adds what a schema can't say (keys that exist, no cycles).
//
// No imports: the skill runs this from its own folder, outside the workspace, so
// skills/request-work/scripts/proposal.ts is a copy of this file, kept identical by a test.

export const PROPOSAL_SCHEMA = 'signal.request-work.proposal/1';

export type Level = 'low' | 'medium' | 'high';
export const LEVELS: readonly Level[] = ['low', 'medium', 'high'];

export type RequestKind = 'feature' | 'bug' | 'chore' | 'mixed';
export type TicketKind = Exclude<RequestKind, 'mixed'>;

/** A level and the one line that justifies it. */
export interface Sizing {
  level: Level;
  reason: string;
}

export interface Risk {
  risk: string;
  likelihood: Level;
  mitigation: string;
}

/** `none`, an existing epic (`#101`) or milestone label to join, or a new epic filed first. */
export type BodyOfWork = 'none' | { existing: string } | { new: { title: string; why: string } };

/** A local key (`a`, `b`, … `aa`) or an existing issue (`#98`). */
export type TicketRef = string;

export interface ProposedTicket {
  key: string;
  title: string;
  kind: TicketKind;
  why: string;
  scope: string[];
  doneWhen: string[];
  impact: Sizing;
  complexity: Sizing;
  /** Area labels the repo already has (`ui`, `daemon`). */
  labels: string[];
  dependsOn: TicketRef[];
  risks: Risk[];
  /** Ids from `request.images`. */
  images: string[];
  duplicateOf: string | null;
}

/** The request-work skill's result. */
export interface RequestProposal {
  schema: typeof PROPOSAL_SCHEMA;
  request: { text: string; images: string[]; project: string };
  summary: string;
  kind: RequestKind;
  bodyOfWork: BodyOfWork;
  tickets: ProposedTicket[];
}

export function asRequestProposal(v: unknown): RequestProposal | null {
  const p = v as RequestProposal | null;
  return p && typeof p === 'object' && p.schema === PROPOSAL_SCHEMA && Array.isArray(p.tickets)
    ? p
    : null;
}

// --- Labels -------------------------------------------------------------------------------

export interface LabelDef {
  name: string;
  color: string;
  description: string;
}

/**
 * The labels Request Work stores its judgements in, as made on this repo while filing #101.
 * Filing creates any a repo lacks before it files, and an area or milestone label new to it too.
 */
export const REQUEST_LABELS: readonly LabelDef[] = [
  {
    name: 'impact:high',
    color: 'B60205',
    description: 'Changes how you work every day, or unblocks much else',
  },
  {
    name: 'impact:medium',
    color: 'E99695',
    description: 'A real improvement, felt some of the time',
  },
  {
    name: 'impact:low',
    color: 'F9D0C4',
    description: 'Nice to have; few people or moments feel it',
  },
  {
    name: 'complexity:high',
    color: '0E4429',
    description: 'Several parts or unknowns; days, likely more than one PR',
  },
  {
    name: 'complexity:medium',
    color: '26A641',
    description: 'One clear design, some new ground; about a day',
  },
  { name: 'complexity:low', color: '9BE9A8', description: 'Well understood and local; hours' },
  { name: 'epic', color: '3E1F79', description: 'A body of work tracked by sub-issues' },
  { name: 'requested', color: 'C2B8F0', description: 'Filed by Request Work from a request' },
];

/** Labels the proposal's fields own; a ticket's `labels` must not name them. */
const MANAGED = /^(impact:|complexity:|epic$|requested$)/;

const KIND_LABEL: Record<TicketKind, string | null> = {
  feature: 'enhancement',
  bug: 'bug',
  chore: null,
};

/** Every label a filed ticket carries, in a stable order. */
export function ticketLabels(t: ProposedTicket, body: BodyOfWork = 'none'): string[] {
  const out = [...t.labels];
  const kind = KIND_LABEL[t.kind];
  if (kind) out.push(kind);
  out.push(`impact:${t.impact.level}`, `complexity:${t.complexity.level}`, 'requested');
  // Joining a milestone label puts it on each ticket; joining an epic (#n) is a sub-issue link.
  if (typeof body === 'object' && 'existing' in body && !body.existing.startsWith('#'))
    out.push(body.existing);
  return [...new Set(out)];
}

// --- What the schema can't check -----------------------------------------------------------

const KEY = /^[a-z]{1,2}$/;
const ISSUE = /^#[1-9][0-9]*$/;

/**
 * Problems with a proposal that already passes its schema: duplicate keys, a `dependsOn` that
 * names no ticket, a ticket that depends on itself, a dependency cycle, an image the request
 * didn't carry, a managed label. One line each, starting with where (`tickets[1].dependsOn`).
 * Empty means filing can proceed in `filingOrder`.
 */
export function checkProposal(p: RequestProposal): string[] {
  const problems: string[] = [];
  const keys = new Map<string, number>();
  p.tickets.forEach((t, i) => {
    if (keys.has(t.key))
      problems.push(`tickets[${i}].key: ${t.key} is also tickets[${keys.get(t.key)}]'s`);
    else keys.set(t.key, i);
  });
  const images = new Set(p.request.images);

  p.tickets.forEach((t, i) => {
    const at = `tickets[${i}]`;
    for (const d of t.dependsOn) {
      if (ISSUE.test(d)) continue;
      if (!KEY.test(d)) problems.push(`${at}.dependsOn: ${d} is neither a key nor #n`);
      else if (d === t.key) problems.push(`${at}.dependsOn: ${t.key} depends on itself`);
      else if (!keys.has(d)) problems.push(`${at}.dependsOn: no ticket has the key ${d}`);
    }
    for (const id of t.images)
      if (!images.has(id)) problems.push(`${at}.images: ${id} is not one of the request's images`);
    for (const l of t.labels)
      if (MANAGED.test(l)) problems.push(`${at}.labels: ${l} comes from the fields, not labels`);
  });

  const cycle = findCycle(p.tickets);
  if (cycle) problems.push(`tickets: dependency cycle ${cycle.join(' → ')}`);
  return problems;
}

/** Local dependencies only: the keys a ticket waits on that are in this proposal. */
function localDeps(t: ProposedTicket, keys: Set<string>): string[] {
  return t.dependsOn.filter((d) => d !== t.key && keys.has(d));
}

function findCycle(tickets: ProposedTicket[]): string[] | null {
  const keys = new Set(tickets.map((t) => t.key));
  const byKey = new Map(tickets.map((t) => [t.key, t]));
  const state = new Map<string, 'open' | 'done'>();
  const path: string[] = [];
  const visit = (k: string): string[] | null => {
    if (state.get(k) === 'done') return null;
    if (state.get(k) === 'open') return [...path.slice(path.indexOf(k)), k];
    state.set(k, 'open');
    path.push(k);
    for (const d of localDeps(byKey.get(k)!, keys)) {
      const found = visit(d);
      if (found) return found;
    }
    path.pop();
    state.set(k, 'done');
    return null;
  };
  for (const t of tickets) {
    const found = visit(t.key);
    if (found) return found;
  }
  return null;
}

/**
 * The keys in the order to file them: every ticket after the ones it depends on, otherwise in
 * the proposal's order, so `ticketBody` can name each dependency by its new number. Assumes
 * `checkProposal` found no cycle.
 */
export function filingOrder(p: RequestProposal): string[] {
  const keys = new Set(p.tickets.map((t) => t.key));
  const byKey = new Map(p.tickets.map((t) => [t.key, t]));
  const out: string[] = [];
  const seen = new Set<string>();
  const place = (k: string) => {
    if (seen.has(k)) return;
    seen.add(k);
    for (const d of localDeps(byKey.get(k)!, keys)) place(d);
    out.push(k);
  };
  for (const t of p.tickets) place(t.key);
  return out;
}

// --- The body template -----------------------------------------------------------------------

/**
 * What finished work leaves behind besides the code, from Signal's config: notes in a Vault, pages
 * in a presentations folder. Null is a trail this person doesn't keep, and nothing asks for it.
 */
export interface Trail {
  vault: string | null;
  presentations: string | null;
}

/** The last line of every ticket's Done when, for the trail its reader keeps; null for none. */
export function presentedLine(trail: Trail): string | null {
  // Ticket text is public in a public repo, so it never says the folder's path.
  const saved = /[\\/]OneDrive[\\/]/i.test(trail.presentations ?? '')
    ? 'a page saved to OneDrive'
    : 'a saved page';
  const page = trail.presentations !== null && `the change is presented (${saved} that shows it)`;
  const note = trail.vault !== null && 'a Vault note is written';
  const line = [page, note].filter(Boolean).join(' and ');
  return line ? line[0]!.toUpperCase() + line.slice(1) : null;
}

export interface BodyContext {
  /** Issue numbers already filed, by local key. A key not here yet is named by its title. */
  numbers?: Record<string, number>;
  /** The epic this ticket is part of, once filed (`bodyOfWork.new`), or `existing` as given. */
  epic?: string;
  /** What finished work leaves behind here. Unset: nothing, and no ticket asks for it. */
  trail?: Trail;
  /** Markdown for each image id, once filing has uploaded it (#102). Missing ids are left out. */
  imageMarkdown?: Record<string, string>;
}

/**
 * A ticket's issue body, in the shape of #101's sub-issues: the why (and its images), Scope,
 * Done when, Depends on, Related (the epic, what it blocks, a likely duplicate), a Risks table,
 * Sizing, and the request it came from, quoted.
 */
export function ticketBody(p: RequestProposal, t: ProposedTicket, ctx: BodyContext = {}): string {
  const numbers = ctx.numbers ?? {};
  const name = (ref: string): string => {
    if (ISSUE.test(ref)) return ref;
    if (numbers[ref] !== undefined) return `#${numbers[ref]}`;
    const other = p.tickets.find((o) => o.key === ref);
    return other ? `"${other.title}"` : ref;
  };
  const out: string[] = [t.why.trim()];

  const pictures = t.images.map((id) => ctx.imageMarkdown?.[id]).filter(Boolean);
  if (pictures.length) out.push(pictures.join('\n\n'));

  out.push('### Scope\n' + t.scope.map((s) => `- ${s.trim()}`).join('\n'));

  const done = t.doneWhen.map((d) => d.trim());
  const presented = ctx.trail ? presentedLine(ctx.trail) : null;
  const said = done.at(-1) ?? '';
  if (
    presented &&
    ((ctx.trail!.presentations !== null && !/present/i.test(said)) ||
      (ctx.trail!.vault !== null && !/vault/i.test(said)))
  )
    done.push(presented);
  out.push('### Done when\n' + done.map((d) => `- [ ] ${d}`).join('\n'));

  const blocks = p.tickets.filter((o) => o.key !== t.key && o.dependsOn.includes(t.key));
  out.push(
    '### Depends on\n' + (t.dependsOn.length ? `${t.dependsOn.map(name).join(', ')}.` : 'Nothing.'),
  );
  // Every other relation under its own heading, so no `#n` in it reads as a dependency (#289).
  const related: string[] = [];
  if (ctx.epic) related.push(`Part of ${ctx.epic}.`);
  if (blocks.length) related.push(`Blocks ${blocks.map((o) => name(o.key)).join(', ')}.`);
  if (t.duplicateOf) related.push(`May duplicate ${t.duplicateOf}.`);
  if (related.length) out.push('### Related\n' + related.join(' '));

  if (t.risks.length)
    out.push(
      '### Risks\n| Risk | Likelihood | Mitigation |\n|---|---|---|\n' +
        t.risks
          .map((r) => `| ${cell(r.risk)} | ${r.likelihood} | ${cell(r.mitigation)} |`)
          .join('\n'),
    );

  out.push(
    '### Sizing\n' +
      `**Impact: ${t.impact.level}.** ${sentence(t.impact.reason)} ` +
      `**Complexity: ${t.complexity.level}.** ${sentence(t.complexity.reason)}`,
  );

  out.push(requestedFrom(p));
  return out.join('\n\n') + '\n';
}

/** A new epic's body (`bodyOfWork.new`): the why, its tickets as a table, and the request. */
export function epicBody(p: RequestProposal, ctx: BodyContext = {}): string {
  const body = p.bodyOfWork;
  const why = typeof body === 'object' && 'new' in body ? body.new.why.trim() : p.summary;
  const numbers = ctx.numbers ?? {};
  const label = (k: string) => (numbers[k] !== undefined ? `#${numbers[k]} ` : '');
  const keyOf = new Map(p.tickets.map((t, i) => [t.key, letter(i)]));
  const rows = p.tickets.map((t, i) => {
    const deps = t.dependsOn.map((d) => keyOf.get(d) ?? d).join(', ') || 'none';
    return `| ${letter(i)} | ${label(t.key)}${cell(t.title)} | ${t.impact.level} | ${t.complexity.level} | ${deps} |`;
  });
  return (
    [
      why,
      '### Tickets\n| | Ticket | Impact | Complexity | Depends on |\n|---|---|---|---|---|\n' +
        rows.join('\n'),
      requestedFrom(p),
    ].join('\n\n') + '\n'
  );
}

function requestedFrom(p: RequestProposal): string {
  const quoted = p.request.text
    .trim()
    .split(/\r?\n/)
    .map((l) => `> ${l}`.trimEnd())
    .join('\n');
  return `---\n*Requested through Request Work:*\n${quoted}`;
}

/** A table cell: one line, pipes escaped. */
function cell(s: string): string {
  return s
    .replace(/\s*\r?\n\s*/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
}

function sentence(s: string): string {
  const t = s.trim();
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

// --- Filing (#106) -------------------------------------------------------------------------

/**
 * What a proposal's hash is taken over: its JSON with every object's keys sorted, so the same
 * proposal hashes the same however it was built. The hash is `sha256:` and the hex digest of
 * this string as UTF-8 (`node:crypto` in signald and file.mjs, `crypto.subtle` in the browser).
 * Filing takes a proposal only with the hash of the copy Chris last saw, as Approve & merge
 * pins a SHA (#80) and Sweep its plan (#29).
 */
export function proposalBasis(p: RequestProposal): string {
  const sorted = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sorted)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, sorted((v as Record<string, unknown>)[k])]),
          )
        : v;
  return JSON.stringify(sorted(p));
}

/** An issue filing made, by the proposal's key (`a`), or `epic` for a new epic. */
export interface FiledIssue {
  key: string;
  n: number;
  title: string;
  url: string;
}

/**
 * What filing did, so far or in all: the run's result, and what file.mjs prints. `done` is
 * false while it runs and when it stopped part way, with `error` saying why; a retry with the
 * same proposal and hash continues from here and files nothing twice.
 */
export interface RequestFiling {
  repo: string;
  hash: string;
  done: boolean;
  epic: FiledIssue | null;
  /** In filing order. */
  tickets: FiledIssue[];
  /** GitHub's own relations made: sub-issues of the epic, and blocked-by links. */
  links: { subIssues: number; blockedBy: number };
  /** The commit on `signal/request-assets` the images are pinned to (#102), if any. */
  assets: string | null;
  /** Labels it had to create on the repo. */
  createdLabels: string[];
  /** What it did instead, e.g. text lines only where a relation API isn't enabled. */
  warnings: string[];
  error?: string;
}

/** `POST /api/requests/file`'s body. */
export interface RequestFileRequest {
  proposal: RequestProposal;
  hash: string;
}

/** Its 202: the run that files, whose result is a `RequestFiling`. */
export interface RequestFileStarted {
  runId: string;
  hash: string;
  /** True when an earlier filing of this proposal stopped part way and this one continues it. */
  resumed: boolean;
}

/** A, B, … Z, AA: how #101 letters its tickets. */
function letter(i: number): string {
  return i < 26 ? String.fromCharCode(65 + i) : letter(Math.floor(i / 26) - 1) + letter(i % 26);
}
