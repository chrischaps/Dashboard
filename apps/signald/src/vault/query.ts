import type { Database } from 'better-sqlite3';
import type { Note } from '@signal/shared';
import type { FrontmatterValue } from './parse.js';

/**
 * Reads over the Vault index (#18), for the routes in `routes/`. Nothing here touches the
 * Vault folder: a body comes from the index, so a preview can never download a cloud-only note.
 *
 * Seams for M3's other two tickets, which run side by side: each builds on these functions in
 * its own new file beside this one, so neither edits the other's lines.
 *
 *   #19 (backlinks, Vault threads) → `vault/threads.ts`. `mentionsOf(n)` gives every note that
 *       writes `#N`, raw, with where and how. Deciding which are direct links (the note's
 *       project is the issue's) and finding keyword links are #19's; persist them through
 *       `VaultIndex.derive` (index.ts) into note_link as `direct` / `keyword`, and read them
 *       back in threads.ts.
 *   #20 (the Vault tab, preview, search) → `vault/browse.ts` if it needs more than
 *       `notesByProject`, `noteBody` and `search`, which are its three reads as they stand.
 *
 * Change this file only to fix it; a shared helper both need can be exported from here.
 */
export interface VaultQueryOptions {
  /** `hydrateVault` from the config: whether cloud-only notes were read at all. */
  hydrate: boolean;
}

export type NoteBody =
  | {
      ok: true;
      note: Note;
      body: string;
      frontmatter: Record<string, FrontmatterValue> | null;
      wikiLinks: string[];
    }
  /** `cloud-only`: listed by title, its body never read, and hydrating is off. */
  | { ok: false; reason: 'missing' | 'cloud-only' };

export interface SearchHit {
  note: Note;
  /** A stretch of the body (or the title) around the match, matches inside `⟦ ⟧`. */
  snippet: string;
  /** FTS5's bm25 rank: lower is better. */
  rank: number;
}

export interface MentionRow {
  note: Note;
  /** `owner/repo` when the note wrote `owner/repo#N`, else ''. */
  repo: string;
  inTitle: boolean;
  paren: boolean;
}

export const HIGHLIGHT = { open: '⟦', close: '⟧' } as const;

export interface VaultQuery {
  /** A project's notes, newest first (by the filename's date, then mtime). */
  notesByProject(projectId: string, limit?: number): Note[];
  /** One note's text for the preview; refuses a cloud-only note unless hydrating. */
  noteBody(path: string): NoteBody;
  /** FTS over titles and bodies; any words, in any order. Cloud-only notes match by title. */
  search(text: string, options?: { projectId?: string; limit?: number }): SearchHit[];
  /** Every note that mentions issue `n`, raw (#19 decides which are direct links). */
  mentionsOf(n: number): MentionRow[];
  /** The notes that `[[link]]` to a title. */
  wikiBacklinks(title: string): Note[];
}

export function vaultQuery(db: Database, options: VaultQueryOptions): VaultQuery {
  const NOTE_COLUMNS = 'n.path, n.title, n.date, n.project_id, n.cloud_only, n.mtime';
  return {
    notesByProject(projectId, limit = 500) {
      return (
        db
          .prepare(
            `SELECT ${NOTE_COLUMNS} FROM note n WHERE n.project_id = ?
             ORDER BY coalesce(n.date, substr(n.mtime, 1, 10)) DESC, n.mtime DESC LIMIT ?`,
          )
          .all(projectId, limit) as Row[]
      ).map(toNote);
    },

    noteBody(path) {
      const row = db
        .prepare(
          `SELECT ${NOTE_COLUMNS}, m.body_indexed, m.frontmatter, f.body
           FROM note n
           JOIN note_meta m ON m.path = n.path
           LEFT JOIN note_fts f ON f.rowid = m.fts_rowid
           WHERE n.path = ?`,
        )
        .get(path) as
        | (Row & { body_indexed: number; frontmatter: string | null; body: string | null })
        | undefined;
      if (!row) return { ok: false, reason: 'missing' };
      if (row.cloud_only === 1 && (!options.hydrate || row.body_indexed !== 1))
        return { ok: false, reason: 'cloud-only' };
      const links = db
        .prepare(`SELECT ref FROM note_link WHERE note_path = ? AND kind = 'wiki' ORDER BY ref`)
        .all(path) as { ref: string }[];
      return {
        ok: true,
        note: toNote(row),
        body: row.body ?? '',
        frontmatter: row.frontmatter
          ? (JSON.parse(row.frontmatter) as Record<string, FrontmatterValue>)
          : null,
        wikiLinks: links.map((l) => l.ref),
      };
    },

    search(text, { projectId, limit = 50 } = {}) {
      const match = ftsQuery(text);
      if (match === null) return [];
      const rows = db
        .prepare(
          `SELECT ${NOTE_COLUMNS},
             snippet(note_fts, -1, '${HIGHLIGHT.open}', '${HIGHLIGHT.close}', '…', 16) AS snippet,
             bm25(note_fts, 0, 5, 1) AS rank
           FROM note_fts JOIN note n ON n.path = note_fts.path
           WHERE note_fts MATCH ? AND (? IS NULL OR n.project_id = ?)
           ORDER BY rank LIMIT ?`,
        )
        .all(match, projectId ?? null, projectId ?? null, limit) as (Row & {
        snippet: string;
        rank: number;
      })[];
      return rows.map((r) => ({ note: toNote(r), snippet: r.snippet, rank: r.rank }));
    },

    mentionsOf(n) {
      const rows = db
        .prepare(
          `SELECT ${NOTE_COLUMNS}, x.repo, x.in_title, x.paren
           FROM note_mention x JOIN note n ON n.path = x.note_path
           WHERE x.n = ? ORDER BY n.date DESC, n.path`,
        )
        .all(n) as (Row & { repo: string; in_title: number; paren: number })[];
      return rows.map((r) => ({
        note: toNote(r),
        repo: r.repo,
        inTitle: r.in_title === 1,
        paren: r.paren === 1,
      }));
    },

    wikiBacklinks(title) {
      return (
        db
          .prepare(
            `SELECT DISTINCT ${NOTE_COLUMNS} FROM note_link l JOIN note n ON n.path = l.note_path
             WHERE l.kind = 'wiki' AND l.target = 'note' AND l.ref = ? COLLATE NOCASE
             ORDER BY n.date DESC`,
          )
          .all(title) as Row[]
      ).map(toNote);
    },
  };
}

/**
 * Turns what someone typed into an FTS5 query that can't be a syntax error: each word becomes
 * a quoted term (the last one a prefix, so results come as you type), all of them required.
 * Null when there's nothing to search for.
 */
export function ftsQuery(text: string): string | null {
  const words = text.match(/[\p{L}\p{N}_]+/gu) ?? [];
  if (words.length === 0) return null;
  return words.map((w, i) => `"${w}"${i === words.length - 1 ? '*' : ''}`).join(' ');
}

interface Row {
  path: string;
  title: string;
  date: string | null;
  project_id: string | null;
  cloud_only: number;
  mtime: string;
}

const toNote = (r: Row): Note => ({
  path: r.path,
  title: r.title,
  date: r.date,
  projectId: r.project_id,
  cloudOnly: r.cloud_only === 1,
  mtime: r.mtime,
});
