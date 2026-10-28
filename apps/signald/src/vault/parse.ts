/**
 * Reading one Vault note (DESIGN.md §6): its title and date from the filename, and from the text
 * its frontmatter, `[[wiki links]]` and issue mentions. Pure functions, so the fixtures in
 * parse.test.ts pin the Vault's real shapes down.
 *
 * The filename carries what a cloud-only note can still tell without being read, so
 * `fromFilename` works alone; `parseNote` adds what only the text has.
 */

/** `#N`, `(#N)` or `owner/repo#N`, as written. */
export interface Mention {
  /** `owner/repo` when the mention names its repo, else ''. */
  repo: string;
  n: number;
  /** In the title (the filename) rather than the body. */
  inTitle: boolean;
  /** Written `(#N)` at least once, the form a title uses to say "this note is about #N". */
  paren: boolean;
}

export interface FilenameFacts {
  title: string;
  /** `YYYY-MM-DD`, from ` - YYYY-MM-DD` at the end or `YYYY-MM-DD - ` at the start. */
  date: string | null;
  mentions: Mention[];
}

export interface ParsedNote extends FilenameFacts {
  /** The YAML block between the opening `---` lines, as plain values; null when there is none. */
  frontmatter: Record<string, FrontmatterValue> | null;
  /** The text after the frontmatter: what FTS indexes and the preview shows. */
  body: string;
  /** `[[Target]]`, `[[Target|alias]]` and `[[Target#heading]]` give `Target`, once each. */
  wikiLinks: string[];
}

export type FrontmatterValue = string | number | boolean | null | string[];

const DATE = String.raw`(\d{4}-\d{2}-\d{2})`;
// The Vault's filenames, by how many use each form on 2026-10-28 (852 notes):
//   734  `Title - 2026-10-28`     4  `Title 2026-10-28`
//    19  `2026-02-05 - Title`    78  `2026-02-05 Title`     17 undated
const DATE_LAST = new RegExp(String.raw`^(.*?)\s+(?:-\s+)?${DATE}$`);
const DATE_FIRST = new RegExp(String.raw`^${DATE}(?:\s+-)?\s+(.*)$`);

/** What the filename alone says: enough to list a cloud-only note without opening it. */
export function fromFilename(file: string): FilenameFacts {
  const stem = file.replace(/\\/g, '/').split('/').pop()!.replace(/\.md$/i, '');
  let title = stem;
  let date: string | null = null;
  const last = DATE_LAST.exec(stem);
  const first = DATE_FIRST.exec(stem);
  if (last && validDate(last[2]!)) [title, date] = [last[1]!, last[2]!];
  else if (first && validDate(first[1]!)) [date, title] = [first[1]!, first[2]!];
  title = title.trim() || stem;
  return { title, date, mentions: mentionsIn(title, true) };
}

/** Everything the note says: the filename's facts plus its text's. */
export function parseNote(file: string, text: string): ParsedNote {
  const facts = fromFilename(file);
  const { frontmatter, body } = splitFrontmatter(text.replace(/^\uFEFF/, ''));
  const date =
    facts.date ??
    (typeof frontmatter?.date === 'string' && validDate(frontmatter.date)
      ? frontmatter.date
      : null);
  return {
    ...facts,
    date,
    frontmatter,
    body,
    wikiLinks: wikiLinksIn(body),
    mentions: [...facts.mentions, ...mentionsIn(body, false)],
  };
}

function validDate(d: string): boolean {
  const t = Date.parse(`${d}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().startsWith(d);
}

/** Splits off a leading `---` block. A block that never closes is body, not frontmatter. */
export function splitFrontmatter(text: string): {
  frontmatter: Record<string, FrontmatterValue> | null;
  body: string;
} {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return { frontmatter: null, body: text };
  return { frontmatter: parseYamlish(m[1]!), body: text.slice(m[0].length) };
}

/**
 * The subset of YAML frontmatter Obsidian notes use: `key: value`, `key: [a, b]` and a key
 * followed by `- item` lines. Anything fancier is kept as its raw string rather than failing.
 */
function parseYamlish(block: string): Record<string, FrontmatterValue> {
  const out: Record<string, FrontmatterValue> = {};
  let listKey: string | null = null;
  for (const line of block.split(/\r?\n/)) {
    const item = /^\s+-\s+(.*)$|^-\s+(.*)$/.exec(line);
    if (item && listKey) {
      const list = out[listKey];
      (Array.isArray(list) ? list : (out[listKey] = [])).push(unquote(item[1] ?? item[2]!));
      continue;
    }
    const kv = /^([A-Za-z0-9_][\w -]*?)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    const [, key, raw] = kv as unknown as [string, string, string];
    listKey = null;
    if (raw === '') {
      out[key] = null;
      listKey = key;
    } else if (/^\[.*\]$/.test(raw)) {
      out[key] = raw
        .slice(1, -1)
        .split(',')
        .map((s) => unquote(s.trim()))
        .filter((s) => s !== '');
    } else out[key] = scalar(raw);
  }
  return out;
}

function scalar(raw: string): FrontmatterValue {
  if (raw === 'true' || raw === 'false') return raw === 'true';
  if (raw === 'null' || raw === '~') return null;
  if (/^-?\d+(\.\d+)?$/.test(raw)) return Number(raw);
  return unquote(raw);
}

function unquote(s: string): string {
  return /^(["']).*\1$/.test(s) ? s.slice(1, -1) : s;
}

/** Fenced blocks and inline code hold commands and colours, not mentions or links. */
function withoutCode(text: string): string {
  return text.replace(/^(```|~~~)[\s\S]*?^\1/gm, ' ').replace(/`[^`\n]*`/g, ' ');
}

export function wikiLinksIn(body: string): string[] {
  const seen = new Set<string>();
  for (const m of withoutCode(body).matchAll(/(!?)\[\[([^\]\n]+?)\]\]/g)) {
    const target = m[2]!.split('|')[0]!.split('#')[0]!.trim();
    if (target === '') continue;
    // An embed of an image or a PDF isn't a link to a note.
    if (m[1] === '!' && /\.(?!md$)[a-z0-9]{2,4}$/i.test(target)) continue;
    seen.add(target.replace(/\.md$/i, ''));
  }
  return [...seen];
}

/**
 * Issue mentions: `#557`, `(#557)` and `chrischaps/soba#12`. A `#` glued to a word, a `/` or
 * a `&` is something else (a URL fragment, an HTML entity), and so is anything in code.
 */
export function mentionsIn(text: string, inTitle: boolean): Mention[] {
  const found = new Map<string, Mention>();
  const re = /(?<![\w&/#.-])(?:([A-Za-z0-9][A-Za-z0-9-]*\/[\w.-]+))?#(\d{1,6})(?!\w)/g;
  const clean = inTitle ? text : withoutCode(text);
  for (const m of clean.matchAll(re)) {
    const repo = m[1] ?? '';
    const n = Number(m[2]);
    const at = m.index;
    const paren = repo === '' && clean[at - 1] === '(' && clean[at + m[0].length] === ')';
    const key = `${repo}#${n}`;
    const before = found.get(key);
    if (before) before.paren ||= paren;
    else found.set(key, { repo, n, inTitle, paren });
  }
  return [...found.values()];
}
