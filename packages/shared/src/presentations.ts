// Presentations: every task ends with a page that shows its change (a claude.ai Artifact),
// linked from the issue's comments, the PR that closed it, or the Vault note written about it. Signal
// finds those links and lists them in Issue focus. claude.ai won't be framed by another site
// (`frame-ancestors 'self'`), so a presentation opens in its own tab, signed in as the user.

/** A claude.ai Artifact link: `claude.ai/artifact/<id>` or `claude.ai/code/artifact/<uuid>`. */
const ARTIFACT_URL = /https:\/\/claude\.ai\/(?:code\/)?artifact\/[A-Za-z0-9-]+/g;

/** One presentation link as it was found in some markdown. */
export interface FoundPresentation {
  url: string;
  /** What the link says it shows: its link text, its table row, or its sentence. Plain text. */
  label: string;
}

/** Where a presentation was linked from. */
export interface PresentationSource {
  kind: 'comment' | 'pr' | 'pr-comment' | 'note';
  /** How to name it: "a comment", "PR #74", "a comment on PR #70", a note's title. */
  name: string;
  /** The issue, comment or PR on GitHub; null for a Vault note. */
  url: string | null;
  /** A Vault note's path, for the Vault tab's preview. */
  notePath?: string;
  /** When the source was written, ISO; null when not known. */
  at: string | null;
}

/** One presentation and every place that links to it, the first-written first. */
export interface Presentation {
  url: string;
  label: string;
  sources: PresentationSource[];
}

/** Link texts that say only that it's a link. The surrounding words are used instead. */
const GENERIC = /^(page|presentation|here|link|artifact|overview|this|demo|see it)$/i;

/**
 * The presentation links in `markdown`. When `issue` is given (one, or a PR's list of the issues
 * it closes; an empty list is no filter), a link whose line names other
 * issues and none of these is left out: one PR can close four issues and give each its own
 * page in a table row, and #23 shouldn't list #22's. A link whose words say nothing more than
 * "presentation" takes `fallback`, the title of the PR or note it was found in.
 */
export function findPresentations(
  markdown: string,
  issue?: number | readonly number[],
  fallback?: string,
): FoundPresentation[] {
  const found = new Map<string, FoundPresentation>();
  for (const line of markdown.split(/\r?\n/)) {
    for (const match of line.matchAll(ARTIFACT_URL)) {
      const url = match[0];
      if (found.has(url)) continue;
      if (issue !== undefined && !aboutIssue(line, issue)) continue;
      const label = labelFor(line, match.index, match.index + url.length);
      found.set(url, { url, label: fallback && isWeakLabel(label) ? fallback : label });
    }
  }
  return [...found.values()];
}

/** Whether a line is about `issue`: it names it, or names no issue at all. */
function aboutIssue(line: string, issue: number | readonly number[]): boolean {
  const named = [...line.replace(ARTIFACT_URL, '').matchAll(/(?<!&)#(\d+)\b/g)].map((m) =>
    Number(m[1]),
  );
  const mine = typeof issue === 'number' ? [issue] : issue;
  return named.length === 0 || mine.length === 0 || named.some((n) => mine.includes(n));
}

/** The words that say what a link shows. */
function labelFor(line: string, at: number, end: number): string {
  // A [text](url) whose text is more than "page".
  const before = line.slice(0, at);
  const text = before.match(/\[([^\]]+)\]\($/)?.[1];
  if (text && !GENERIC.test(plain(text)) && !text.includes('claude.ai')) return plain(text);

  // A table row: its first cell, which names the ticket.
  if (/^\s*\|/.test(line)) {
    const first = line.split('|').map(plain).find(Boolean);
    if (first) return first;
  }

  // A sentence: its words up to the link, and a parenthesis just after it ("Presentation:
  // URL (how the guard judges a commit)").
  const after = line.slice(end).replace(/^\)/, '');
  const paren = after.match(/^\s*\(([^)]+)\)/)?.[1];
  const lead = plain(before.replace(/\[[^\]]*\]\($/, ''))
    .split(/(?<=[.!?])\s+(?=[A-Z*])/)
    .pop()!
    .replace(/[\s:·—–-]+$/, '');
  const words = [lead, paren ? `(${plain(paren)})` : ''].filter(Boolean).join(' ');
  return words || 'Presentation';
}

/**
 * Whether a label says nothing of what the page shows: only dates, issue and PR numbers, and
 * words like "presentation" ("2026-10-28 · PR #66 · presentation").
 */
export function isWeakLabel(label: string): boolean {
  return (
    label
      .replace(/\d{4}-\d{2}-\d{2}/g, '')
      .replace(/[\w.-]*\/?[\w.-]*#\d+/g, '')
      .replace(
        /\b(date|presentation|page|pr|issue|here|link|artifact|overview|demo|signal)\b/gi,
        '',
      )
      .replace(/[\s:·—–\-()*.,|]+/g, '') === ''
  );
}

/** Markdown down to its words: no emphasis, code ticks, links' URLs or stray pipes. */
function plain(md: string): string {
  return md
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[*_`|>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * A PR's presentations (#270): its body's links, then its comments', oldest first. Agents
 * often post the page as a comment once the PR is open, so reading only the body says "none"
 * about a page that exists. The body is dated the PR's creation, so it comes first. `issue`
 * skips a link on a line about other issues, as `findPresentations` does.
 */
export function pullPresentations(
  pr: {
    number: number;
    title?: string;
    url: string | null;
    body: string | null;
    createdAt: string | null;
    comments: { body: string; createdAt: string | null; url: string | null }[];
  },
  issue?: number | readonly number[],
): Presentation[] {
  const found: { source: PresentationSource; links: FoundPresentation[] }[] = [];
  const add = (source: PresentationSource, body: string) => {
    const links = findPresentations(body, issue, pr.title);
    if (links.length > 0) found.push({ source, links });
  };
  add({ kind: 'pr', name: `PR #${pr.number}`, url: pr.url, at: pr.createdAt }, pr.body ?? '');
  for (const c of pr.comments)
    add(
      { kind: 'pr-comment', name: `a comment on PR #${pr.number}`, url: c.url, at: c.createdAt },
      c.body,
    );
  return mergePresentations(found);
}

/**
 * Many sources' links into one list, a presentation once however many places link it. A
 * presentation keeps the label of its first source that says what it shows; the
 * list runs oldest first, the order the work was done in.
 */
export function mergePresentations(
  found: { source: PresentationSource; links: FoundPresentation[] }[],
): Presentation[] {
  const byUrl = new Map<string, Presentation>();
  // Undated sources last. ISO times compare as plain strings.
  const when = (s: PresentationSource) => s.at ?? '￿';
  const ordered = [...found].sort((a, b) =>
    when(a.source) < when(b.source) ? -1 : when(a.source) > when(b.source) ? 1 : 0,
  );
  for (const { source, links } of ordered) {
    for (const link of links) {
      const had = byUrl.get(link.url);
      if (!had) byUrl.set(link.url, { url: link.url, label: link.label, sources: [source] });
      else {
        had.sources.push(source);
        if (isWeakLabel(had.label) && !isWeakLabel(link.label)) had.label = link.label;
      }
    }
  }
  return [...byUrl.values()];
}
