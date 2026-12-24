// Presentations: every task ends with a page that shows its change, linked from the issue's
// comments, the PR that closed it, or the Vault note written about it. Signal finds those links
// and lists them in Issue focus. A page is one of two kinds:
//
//   - a file in a folder called `Presentations` somewhere under home, as
//     `…/Presentations/<project>/<date> - <title>.html` (#318). Put it in a synced folder and every
//     machine has it. signald serves it at `/api/presentations/<project>/<file>`.
//   - a claude.ai Artifact. Pages went here until the account hit its 1,000-artifact limit
//     on 2026-11-20. claude.ai won't be framed by another site, so it opens in its own tab.

/** A claude.ai Artifact link: `claude.ai/artifact/<id>` or `claude.ai/code/artifact/<uuid>`. */
const ARTIFACT_URL = /https:\/\/claude\.ai\/(?:code\/)?artifact\/[A-Za-z0-9-]+/g;

/** Where signald serves the presentations saved to disk (#318). */
export const PRESENTATIONS_PATH = '/api/presentations';

/**
 * A presentation saved to disk, however its path was written: `~/…`, `C:\Users\<u>\…` with either
 * slash, Git Bash's `/c/Users/<u>/…`, macOS's `/Users/<u>/…`, Linux's `/home/<u>/…`, or a
 * `file:///` URL, and whatever folders lie between home and `Presentations`.
 * Group 1 is the project's folder and group 2 the file. A name may hold spaces, so a backtick, a
 * quote, an angle bracket or the end of the line ends one, and the file ends at its first `.html`.
 */
const LOCAL_PATH =
  /(?:file:\/\/\/)?(?:~|\$HOME|%USERPROFILE%|[A-Za-z]:[\\/]Users[\\/][^\\/\s`"'<>|]+|(?:\/[A-Za-z])?\/Users\/[^\\/\s`"'<>|]+|\/?home\/[^\\/\s`"'<>|]+)(?:[\\/][^\\/\r\n`"<>|*?]+){0,8}?[\\/]Presentations[\\/]([^\\/\r\n`"<>|*?]+)[\\/]([^\\/\r\n`"<>|*?]+?\.html?)(?!\w)/gi;

/** A saved presentation's project folder and file, from its served URL; null for any other. */
export function localPresentation(url: string): { project: string; file: string } | null {
  if (!url.startsWith(`${PRESENTATIONS_PATH}/`)) return null;
  const [project, file, ...rest] = url.slice(PRESENTATIONS_PATH.length + 1).split('/');
  if (!project || !file || rest.length > 0) return null;
  try {
    return { project: decodeURIComponent(project), file: decodeURIComponent(file) };
  } catch {
    return null;
  }
}

/** The URL signald serves a project's presentation file at. */
export function presentationUrl(project: string, file: string): string {
  return `${PRESENTATIONS_PATH}/${encodeURIComponent(project)}/${encodeURIComponent(file)}`;
}

/**
 * Where a presentation lives, said briefly so two can be told apart: `saved · Dashboard` for
 * a saved file, `artifact WNQLSxp3` for a claude.ai Artifact.
 */
export function presentationPlace(url: string): string {
  const local = localPresentation(url);
  if (local) return `saved · ${local.project}`;
  return `artifact ${(url.split('/').pop() ?? '').slice(0, 8)}`;
}

/**
 * What a presentation file's name says it shows: `2026-11-20 - Ended Means Ended (#305).html`
 * reads "Ended Means Ended". The date, the extension and a closing issue tag are dropped.
 */
export function presentationTitle(file: string): string {
  const title = file
    .replace(/\.html?$/i, '')
    .replace(/^\d{4}-\d{2}-\d{2}\s*[-–—·]?\s*/, '')
    .replace(/\s*\((?:#|GH-)?\d+\)\s*$/i, '')
    .trim();
  return title || file;
}

/** Every presentation link on one line, in the order written, and where each one sits. */
function linksOn(line: string): { url: string; at: number; end: number; local: boolean }[] {
  const links = [...line.matchAll(ARTIFACT_URL)].map((m) => ({
    url: m[0],
    at: m.index,
    end: m.index + m[0].length,
    local: false,
  }));
  for (const m of line.matchAll(LOCAL_PATH)) {
    let [project, file] = [m[1]!.trim(), m[2]!];
    if (/^file:/i.test(m[0]) || /%[0-9A-Fa-f]{2}/.test(m[0])) {
      try {
        [project, file] = [decodeURIComponent(project), decodeURIComponent(file)];
      } catch {
        // Not URL-encoded after all: a name with a `%` in it.
      }
    }
    const url = presentationUrl(project, file);
    links.push({ url, at: m.index, end: m.index + m[0].length, local: true });
  }
  return links.sort((a, b) => a.at - b.at);
}

/** A line without its presentation links, so the names in them don't count as its words. */
const withoutLinks = (line: string) => line.replace(ARTIFACT_URL, '').replace(LOCAL_PATH, '');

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
    for (const { url, at, end, local } of linksOn(line)) {
      if (found.has(url)) continue;
      if (issue !== undefined && !aboutIssue(line, issue)) continue;
      // A file's own name says what it shows better than the sentence round it ("The Artifact
      // quota is full, so it's a local file:"), so only link text beats it.
      const label = local
        ? (linkText(line, at) ?? presentationTitle(localPresentation(url)!.file))
        : labelFor(line, at, end);
      found.set(url, { url, label: fallback && isWeakLabel(label) ? fallback : label });
    }
  }
  return [...found.values()];
}

/** Whether a line is about `issue`: it names it, or names no issue at all. */
function aboutIssue(line: string, issue: number | readonly number[]): boolean {
  const named = [...withoutLinks(line).matchAll(/(?<!&)#(\d+)\b/g)].map((m) => Number(m[1]));
  const mine = typeof issue === 'number' ? [issue] : issue;
  return named.length === 0 || mine.length === 0 || named.some((n) => mine.includes(n));
}

/** The text of the `[text](url)` or `[text](<path>)` a link sits in, when it says more than "page". */
function linkText(line: string, at: number): string | null {
  const text = line.slice(0, at).match(/\[([^\]]+)\]\(<?$/)?.[1];
  if (
    !text ||
    GENERIC.test(plain(text)) ||
    text.includes('claude.ai') ||
    /[\\/]Presentations[\\/]/i.test(text)
  )
    return null;
  return plain(text);
}

/** The words that say what a link shows. */
function labelFor(line: string, at: number, end: number): string {
  // A [text](url) whose text is more than "page".
  const before = line.slice(0, at);
  const text = linkText(line, at);
  if (text) return text;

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
