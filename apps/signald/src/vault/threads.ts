import type { Database } from 'better-sqlite3';
import type { IssueThread, IssueThreads, Note } from '@signal/shared';
import { findPresentations } from '@signal/shared';
import type { VaultQuery } from './query.js';

/**
 * Vault threads (#19, DESIGN.md §6): the notes that already know something about an issue.
 *
 *   direct   the note writes the issue's number where it counts: `(#N)` in its title or `#N`
 *            in its body, and it belongs to the issue's project (its title prefix is one of the
 *            project's aliases), so `#N` means this repo's N. `owner/repo#N` names the repo
 *            itself, so it's direct from any note.
 *   keyword  the note shares a distinctive word with the issue's title. Weak, and labelled so.
 *
 * Both are worked out when asked, not stored: a direct link depends on the note's project,
 * which arrives with the `note` rows after the index is written (so a `VaultIndex.derive` hook
 * would read last pass's project), and a keyword link depends on the issue's title, which
 * GitHub can change at any time. Over 853 notes the whole answer takes a millisecond or two.
 */

/** At most this many keyword threads per issue. */
export const KEYWORD_CAP = 5;
/** At most this many of the title's words are searched for: the rarest ones. */
export const MAX_TERMS = 3;
/**
 * A word is distinctive when at most this share of the project's notes use it (or at most
 * MIN_DF notes, for a small project). "Grass" is in 51 of The Capitol's 374 notes and says
 * little; "faucet" is in 2.
 */
export const DISTINCT_SHARE = 0.02;
export const MIN_DF = 2;

/**
 * Words that carry no subject: English function words, and the verbs every issue title uses.
 * Words under three letters and plain numbers are dropped separately.
 */
export const STOP_WORDS: ReadonlySet<string> = new Set(
  (
    'about above after again against all also and any are aren as because been before being ' +
    'below between both but can cannot could did does doing don down during each even every ' +
    'few for from further had has have having her here hers him his how into isn its itself ' +
    'just more most much must not now off once only other our ours out over own same she ' +
    'should some still such than that the their theirs them then there these they this those ' +
    'through too under until upon very was wasn were what when where which while who whom why ' +
    'will with within without would yet you your yours ' +
    // Issue-title verbs and nouns: they say what kind of ticket it is, not what it's about.
    'add adds added allow bug change fix fixes fixed get gets handle instead issue make makes ' +
    'move need needs new one ones remove show shows support take takes ticket two use uses ' +
    'using way work works'
  ).split(/\s+/),
);

/** The title's candidate terms, in order, lowercased, once each. */
export function titleTerms(title: string): string[] {
  const words = (title.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []).filter(
    (w) => w.length >= 3 && !/^\d+$/.test(w) && !STOP_WORDS.has(w),
  );
  return [...new Set(words)];
}

export interface ThreadsInput {
  projectId: string;
  n: number;
  /** The issue's title; null when the store doesn't know the issue, so there are no keywords. */
  title: string | null;
}

export function issueThreads(db: Database, vault: VaultQuery, input: ThreadsInput): IssueThreads {
  const { projectId, n } = input;
  const same = (a: string | null) => a !== null && a.toLowerCase() === projectId.toLowerCase();

  // Direct: from #18's raw mentions. A note can mention N in its title and its body; the
  // title wins, as the stronger of the two.
  const direct = new Map<string, IssueThread>();
  for (const m of vault.mentionsOf(n)) {
    const ours = m.repo !== '' ? same(m.repo) : same(m.note.projectId);
    const counts = m.inTitle ? m.paren : true;
    if (!ours || !counts) continue;
    const via = m.inTitle ? 'title' : 'body';
    const had = direct.get(m.note.path);
    if (!had || via === 'title') direct.set(m.note.path, { note: m.note, kind: 'direct', via });
  }

  // A direct note's presentations: the page its session made, linked where it wrote it up.
  // Keyword notes are only maybe about the issue, so their links aren't offered as its pages,
  // and nor are a note's whose title names another issue: "the command bar (#25)" mentions
  // #23 in passing, and its page is #25's.
  for (const thread of direct.values()) {
    const named = [...thread.note.title.matchAll(/\(#(\d+)\)/g)].map((m) => Number(m[1]));
    if (named.length > 0 && !named.includes(n)) continue;
    const read = vault.noteBody(thread.note.path);
    const links = read.ok ? findPresentations(read.body, n, noteLabel(thread.note.title)) : [];
    if (links.length > 0) thread.presentations = links;
  }

  // Keyword: the title's rarest words within the project, then the notes that use them. FTS
  // is asked on its own and the project applied after: joined to `note`, SQLite runs the
  // match once per note.
  const notes = projectNotes(db, projectId);
  const candidates = input.title ? titleTerms(input.title) : [];
  const limit = Math.max(MIN_DF, notes.byPath.size * DISTINCT_SHARE);
  const scored = candidates
    .map((term, i) => ({ term, i, hits: matching(db, notes.byPath, `"${term}"`) }))
    .filter((t) => t.hits.length > 0 && t.hits.length <= limit)
    .sort((a, b) => a.hits.length - b.hits.length || a.i - b.i)
    .slice(0, MAX_TERMS);
  const terms = scored.map((t) => t.term);

  const keyword: IssueThread[] = [];
  // bm25 over all the chosen terms ranks a note using two of them above one using one, and a
  // rarer word above a commoner one.
  const ranked =
    terms.length > 0 ? matching(db, notes.byPath, terms.map((t) => `"${t}"`).join(' OR ')) : [];
  for (const path of ranked) {
    if (direct.has(path)) continue;
    const matched = scored.filter((t) => t.hits.includes(path)).map((t) => t.term);
    keyword.push({ note: notes.byPath.get(path)!, kind: 'keyword', terms: matched });
    if (keyword.length === KEYWORD_CAP) break;
  }

  return {
    projectId,
    n,
    threads: [...direct.values(), ...keyword],
    terms,
    cloudOnly: notes.cloudOnly,
  };
}

/** The project's notes by path, and how many are cloud-only with their bodies unread. */
function projectNotes(db: Database, projectId: string) {
  const rows = db
    .prepare(
      `SELECT n.path, n.title, n.date, n.project_id, n.cloud_only, n.mtime,
         coalesce(m.cloud_only = 1 AND m.body_indexed = 0, 0) AS unread
       FROM note n LEFT JOIN note_meta m ON m.path = n.path
       WHERE n.project_id = ? COLLATE NOCASE`,
    )
    .all(projectId) as (NoteRow & { unread: number })[];
  return {
    byPath: new Map(rows.map((r) => [r.path, toNote(r)])),
    cloudOnly: rows.filter((r) => r.unread === 1).length,
  };
}

/** The paths, best match first, of the project's notes whose title or body match. */
function matching(db: Database, project: Map<string, Note>, match: string): string[] {
  const rows = db
    .prepare(
      `SELECT path FROM note_fts WHERE note_fts MATCH ? ORDER BY bm25(note_fts, 0, 5, 1), path`,
    )
    .all(match) as { path: string }[];
  return rows.map((r) => r.path).filter((p) => project.has(p));
}

/** A note's title as a presentation's label: without its project, date or issue number. */
export function noteLabel(title: string): string {
  return title
    .replace(/^[^-]{1,40} - /, '')
    .replace(/\s*-?\s*\d{4}-\d{2}-\d{2}\s*-?\s*/g, ' ')
    .replace(/\s*\(#\d+\)/g, '')
    .trim();
}

/** The issue's title as the store last saw it, or null. */
export function issueTitle(db: Database, projectId: string, n: number): string | null {
  const row = db
    .prepare('SELECT title FROM issue WHERE project_id = ? COLLATE NOCASE AND n = ?')
    .get(projectId, n) as { title: string } | undefined;
  return row?.title ?? null;
}

interface NoteRow {
  path: string;
  title: string;
  date: string | null;
  project_id: string | null;
  cloud_only: number;
  mtime: string;
}

const toNote = (r: NoteRow): Note => ({
  path: r.path,
  title: r.title,
  date: r.date,
  projectId: r.project_id,
  cloudOnly: r.cloud_only === 1,
  mtime: r.mtime,
});
